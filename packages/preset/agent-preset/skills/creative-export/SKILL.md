---
name: creative-export
description: Export trusted Blender scenes, FreeCAD STEP solids, KiCad schematics, LibreOffice documents, Krita paintings and Inkscape SVGs to new local files.
---

Work only in the selected computer. Use this skill for a requested export of a trusted local file. Keep unknown projects, downloaded documents, embedded code and external asset links in an isolated environment. Never enable macros, install tools, change execution targets, access unrelated files or publish an output as part of an export.

Use the bundled `scripts/export.py` with Python 3.9 or later. Prefer `skill_script` when available. Otherwise run the bundled file from the skill directory with the normal session shell and sandbox, passing arguments separately. If the bundle is unavailable in that computer, report the missing resource. Do not switch to the Host.

1. Run with `--list` to check executable paths in the current computer. This launches no application. If the requested application is absent, identify it. Use `--tool-path` only for a trusted absolute installation path the user supplied.
2. Confirm the request identifies the input, type of export and a new destination inside the authorized workspace. For a request only to inspect or plan, stop before export. Keep one output per invocation. Reject untrusted source files on the Host even when an application reports it can open them.
3. Run with `--export APP INPUT OUTPUT`. For example, `["--export","inkscape","logo.svg","logo-review.png"]`. Use an existing parent directory. No command string, extra application arguments, user macro or script is accepted.
4. Check the returned file and preview it when a viewer is available. Report the output path, target computer and any missing visual or engineering validation. A preview does not establish print, fabrication or design readiness.

| APP | Input | Output |
| --- | --- | --- |
| blender | .blend with camera and self-contained assets | .png of frame 1, automatic Python execution disabled |
| freecad | .step or .stp solid | .stl mesh through FreeCADCmd, without dimensions or assembly data |
| kicad | .kicad_sch | .pdf schematic from kicad-cli |
| libreoffice | .docx, .xlsx, .pptx, .odt, .ods, .odp | .pdf using a fresh headless profile |
| krita | .kra | flattened .png, may require a display |
| inkscape | .svg | .png or .pdf through Inkscape 1.x |

If an application requires a dialog, a missing font, a display, a password, or an external asset, stop and report it. Do not overwrite the source or a previous export.
