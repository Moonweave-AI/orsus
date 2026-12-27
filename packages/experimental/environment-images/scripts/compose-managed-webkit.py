"""Compose an ARM64 GUI from the local base, pinned Debian packages and the managed GTK launcher."""

import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
from urllib.parse import urlsplit
from uuid import uuid4


HERE = Path(__file__).resolve().parent
GUI = HERE.parent / "images" / "env-gui"
RECIPE = HERE / "managed-webkit.Dockerfile"
PACKAGES = HERE / "managed-webkit-arm64.sha256"


def sha256(path):
    """Hash the staged bytes in bounded memory."""
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def inputs(context, cache, download):
    """Stage only the packages in the release list and verify each before passing it to Docker."""
    shutil.copyfile(RECIPE, context / "Dockerfile")
    for filename in ["orsus-web", "orsus-web.desktop"]:
        shutil.copyfile(GUI / filename, context / filename)
    target = context / "debs"
    target.mkdir()
    for line in PACKAGES.read_text().splitlines():
        expected, url = line.split()
        parsed = urlsplit(url)
        if parsed.scheme != "https" or parsed.netloc != "deb.debian.org" or not parsed.path.endswith(".deb"):
            raise ValueError(f"Unexpected Debian package URL {url}")
        name = Path(parsed.path).name
        package = target / name
        if package.exists():
            raise ValueError(f"Duplicate package {name}")
        source = cache / name
        if source.is_file():
            shutil.copyfile(source, package)
        elif download:
            subprocess.run(["curl", "-q", "--fail", "--show-error", "--silent", "--max-time", "300",
                            "--proto", "=https", "--output", package, url], check=True)
        else:
            raise FileNotFoundError(f"Missing {source}. Provide the release cache or specify --download.")
        if sha256(package) != expected:
            raise ValueError(f"SHA-256 mismatch for {name}")
        if not source.exists():
            cache.mkdir(parents=True, exist_ok=True)
            with source.open("xb") as output, package.open("rb") as stream:
                shutil.copyfileobj(stream, output)


def verify_export(path, digest):
    """Check that Docker exported the requested untagged image with one Linux ARM64 manifest."""
    with tarfile.open(path) as archive:
        root, = json.load(archive.extractfile("index.json"))["manifests"]
        if root["digest"] != digest or "org.opencontainers.image.ref.name" in root.get("annotations", {}):
            raise ValueError("Unexpected digest or tag in exported index")
        if any(entry.get("RepoTags") for entry in json.load(archive.extractfile("manifest.json"))):
            raise ValueError("Docker export contains tags")
        data = archive.extractfile("blobs/" + digest.replace(":", "/")).read()
        if digest != "sha256:" + hashlib.sha256(data).hexdigest():
            raise ValueError("Image index checksum mismatch")
        platform, = (item for item in json.loads(data)["manifests"]
                     if item["platform"]["architecture"] == "arm64" and item["platform"]["os"] == "linux")
        return platform["digest"]


def main():
    """Build a new local tag and export fresh pins alongside the tag-free archive."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", required=True, type=Path, help="directory of verified ARM64 Debian packages")
    parser.add_argument("--output", required=True, type=Path, help="new directory for gui.tar and release metadata")
    parser.add_argument("--download", action="store_true", help="fetch missing Debian packages via curl")
    args = parser.parse_args()
    if args.output.exists():
        parser.error("--output must be a new directory")
    base = RECIPE.read_text().split()[1].split("@")[1]
    subprocess.run(["docker", "image", "inspect", base], check=True, stdout=subprocess.DEVNULL)
    tag = "orsus/env-gui:webkit-" + uuid4().hex[:16]
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=args.output.parent) as work:
        context = Path(work) / "inputs"
        context.mkdir()
        inputs(context, args.cache, args.download)
        subprocess.run(["docker", "buildx", "build", "--load", "--platform", "linux/arm64", "--network", "none",
                        "--build-arg", "SOURCE_DATE_EPOCH=1798156800", "--target", "desktop", "-t", tag, context], check=True)
        digest = subprocess.check_output(["docker", "image", "inspect", "--format", "{{.Id}}", tag], text=True).strip()
        stage = Path(work) / "release"
        stage.mkdir()
        archive = stage / "gui.tar"
        subprocess.run(["docker", "image", "save", "--output", archive, digest], check=True)
        platform = verify_export(archive, digest)
        pins = {"tag": tag, "ref": "orsus/env-gui@" + digest, "platformRef": "orsus/env-gui@" + platform,
                "archiveSha256": sha256(archive)}
        (stage / "gui.ref").write_text(pins["ref"] + "\n")
        (stage / "gui.tar.sha256").write_text(pins["archiveSha256"] + "\n")
        (stage / "pins.json").write_text(json.dumps(pins, indent=2) + "\n")
        stage.rename(args.output)
        print(json.dumps(pins))


if __name__ == "__main__":
    main()
