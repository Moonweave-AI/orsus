"""Run targeted storage mutations on a scratch copy with a disposable PG17 server and file-backed SQLite."""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path

from embedded_mutation_harness import MUTATIONS as EMBEDDED_BASELINE
from mutation_harness import MUTATIONS as PG_BASELINE

WORKTREE = Path(__file__).resolve().parents[3]
PG_IMAGE = 'paradedb/paradedb:0.28.0-pg17'
LAYER0 = 'layer0-passages-trajectories.spec.ts'
LIVING_VIEWS = 'v4-temporal-memscenes-shield.spec.ts'
FEEDBACK_EFFECTS = 'feedback-effects.spec.ts'
RETAIN_ACTION_RECEIPTS = 'v72-retain-action-receipts.spec.ts'
PG_CLOSURE_SOURCES = 'v73-fact-closure-sources.spec.ts'
SQLITE_CLOSURE_FENCES = 'v73-closure-fences.spec.ts'
PARTIAL_PROJECTION = 'v73-partial-projection.spec.ts'


@dataclass(frozen=True)
class Mutation:
    id: str
    file: str
    target: str
    replacement: str
    test_file: str
    test_name: str


def mutation(backend: str, key: str, file: str, target: str, replacement: str, spec: str, test: str, *,
             test_backend: str | None = None) -> Mutation:
    package = f'packages/experimental/memory-{backend}'
    test_package = f'packages/experimental/memory-{test_backend or backend}'
    return Mutation(key, file if file.startswith('memory-system/') else f'{package}/{file}', target, replacement,
                    f'{test_package}/tests/{spec}', re.escape(test))


MUTATIONS = [
    Mutation(m.id, f'packages/experimental/memory-embedded/{m.rel_file}', m.target, m.replacement,
             f'packages/experimental/memory-embedded/{m.test_file}', '')
    for m in EMBEDDED_BASELINE
] + [
    Mutation(m.id, f'packages/experimental/memory-pg/{m.rel_file}', m.target, m.replacement,
             f'packages/experimental/memory-pg/{m.test_file}', pattern)
    for m, pattern in zip(PG_BASELINE, (
        'Barrier 4:', 'bitemporal history', 'Barrier 8:', 'embedding_space_id across',
        'Barrier 3:', 'Barrier 6:', 'Barrier 5:', 'Barrier 2:',
    ))
] + [
    mutation('embedded', 'sqlite-passage-fts', 'src/storage.ts',
             'DELETE FROM passages_fts WHERE tenant_id = ? AND passage_id = ?',
             'DELETE FROM passages_fts WHERE tenant_id = ? AND passage_id = ? AND 0',
             LAYER0, 'stores/searches trajectories'),
    mutation('embedded', 'sqlite-passage-embedding', 'src/storage.ts',
             'DELETE FROM passage_embeddings WHERE tenant_id = ? AND passage_id = ?',
             'DELETE FROM passage_embeddings WHERE tenant_id = ? AND passage_id = ? AND 0',
             LAYER0, 'stores/searches trajectories'),
    mutation('embedded', 'sqlite-passage-serialized-text', 'src/storage.ts',
             "            ...parsedP,\n            text: '',",
             "            ...parsedP,\n            text: parsedP.text,",
             LAYER0, 'stores/searches trajectories'),
    mutation('embedded', 'sqlite-passage-resolved-anchor', 'src/storage.ts',
             "resolved_time_anchors_json = '[]', record_json = ?",
             'resolved_time_anchors_json = resolved_time_anchors_json, record_json = ?',
             LAYER0, 'stores/searches trajectories'),
    mutation('embedded', 'sqlite-versioned-cache-source', 'src/storage.ts',
             'purgedIds.has(id) || purgedIds.has(extractRawObjectId(id))',
             'purgedIds.has(id)',
             LAYER0, 'stores/searches trajectories'),
    mutation('embedded', 'sqlite-passage-only-replay', 'src/storage.ts',
             "case 'passage': delPassages.add(tombstone.target_id); break",
             "case 'passage': break",
             LAYER0, 'stores/searches trajectories'),
    mutation('embedded', 'sqlite-topic-centroid', 'src/storage.ts',
             'centroid_vector_blob = NULL, cluster_count = 1, record_json = ?',
             'cluster_count = 1, record_json = ?',
             LIVING_VIEWS, 'lists >100 active facts'),
    mutation('embedded', 'sqlite-composite-fact-required-source', 'src/storage.ts',
             'affected.length === fact.source_refs.length || affected.some(ref => ref.required_for_derivation === true)',
             'affected.length === fact.source_refs.length',
             LIVING_VIEWS, 'purges a synthesized fact when one required fragment is deleted'),
    mutation('pg', 'pg-passage-source', 'src/repos/deletion.ts',
             'rp.observation_id = ANY($3::text[])',
             'NOT (rp.observation_id = ANY($3::text[]))',
             LAYER0, 'purges Layer 0 passages'),
    mutation('pg', 'pg-passage-resolved-anchor', 'src/repos/deletion.ts',
             "resolved_time_anchors = '[]'::jsonb, retention_status = 'purged'",
             "retention_status = 'purged'",
             LAYER0, 'purges Layer 0 passages'),
    mutation('pg', 'pg-observation-log-source', 'src/repos/deletion.ts',
             'cardinality($3::text[]) > 0 AND mm.source_observation_ids && $3::text[]',
             'cardinality($3::text[]) > 0 AND FALSE',
             LIVING_VIEWS, 'lists >100 active facts'),
    mutation('pg', 'pg-topic-centroid', 'src/repos/deletion.ts',
             'centroid_vector = NULL, cluster_count = 1,',
             'cluster_count = 1,',
             LIVING_VIEWS, 'lists >100 active facts'),
    mutation('pg', 'pg-restore-versioned-cache-source', 'memory-system/infra/restore_with_tombstones.sh',
             "        OR c.obj_id = substring(src.raw_id FROM '^(?:F|E|O|P|L0|T|MC|MM):(.+):v[0-9]+$')\n",
             '',
             LAYER0, 'purges Layer 0 passages'),
    mutation('embedded', 'sqlite-reader-feedback-duplicate', 'src/storage.ts',
             "if (exact !== undefined && colNullableString(exact['processed_at']) !== null) return true",
             "if (false && exact !== undefined && colNullableString(exact['processed_at']) !== null) return true",
             FEEDBACK_EFFECTS, 'projects and revises exact reader feedback on SQLite', test_backend='pipeline'),
    mutation('pg', 'pg-reader-feedback-retract-reward', 'src/repos/feedback.ts',
             'const oldRewards = priorTargets.filter(item => item.reward !== null && eligible.has(item.scopeId)',
             'const oldRewards = priorTargets.filter(item => false && item.reward !== null && eligible.has(item.scopeId)',
             FEEDBACK_EFFECTS, 'projects and revises exact reader feedback on PostgreSQL', test_backend='pipeline'),
    mutation('pg', 'pg-persist-reader-exposure', 'src/repos/read-gate.ts',
             'contextPack.retrievedIds, contextPack.presentedIds, contextPack.removedIds, contextPack.readerPresentedIds ?? null,',
             'contextPack.retrievedIds, contextPack.presentedIds, contextPack.removedIds, null,',
             FEEDBACK_EFFECTS, 'projects and revises exact reader feedback on PostgreSQL', test_backend='pipeline'),
    mutation('pg', 'pg-retain-collapse-distinct-equivalents', 'src/repos/facts.ts',
             "const equivalent = action.onEquivalentExists === 'create_distinct'\n"
             '      ? undefined\n'
             '      : overlappingSupported.find(r => r.proposition_key === propositionKey)',
             'const equivalent = overlappingSupported.find(r => r.proposition_key === propositionKey)',
             RETAIN_ACTION_RECEIPTS, 'retains reserved identities for two equivalent propositions on PostgreSQL',
             test_backend='pipeline'),
    mutation('pipeline', 'pg-retain-replay-latest-for-missing-revision', 'src/adapters/pg-storage.ts',
             'const exact = history.find(h => h.revision === applied.revision)',
             'const exact = history.find(h => h.revision === applied.revision) ?? history.at(-1)',
             RETAIN_ACTION_RECEIPTS, 'rejects a PostgreSQL receipt whose exact revision cannot be loaded'),
    mutation('pg', 'pg-skip-immediate-closure-revision-revocation', 'src/repos/deletion.ts',
             'const retiredClosures = await applyFactClosureFences(client, ctx.tenantId, sortedScopes, tombstoneIds)\n'
             "      let status: DeletionReceiptRecord['status'] = 'tombstoned'",
             'const retiredClosures = 0\n'
             "      let status: DeletionReceiptRecord['status'] = 'tombstoned'",
             PG_CLOSURE_SOURCES, 'retires only the witnessed revision on deletion and replay after update via closure-source'),
    mutation('pg', 'pg-restore-old-snapshot-with-unbounded-predecessor', 'memory-system/infra/restore_with_tombstones.sh',
             'SET recorded_to = b.recorded_cutoff, is_latest = false',
             'SET recorded_to = f.recorded_to, is_latest = false',
             PG_CLOSURE_SOURCES, 'retires only the witnessed revision on deletion and replay after update via closure-origin'),
    mutation('embedded', 'sqlite-restore-old-snapshot-with-unbounded-predecessor', 'src/storage.ts',
             'this.#boundPriorFactRevisionInTx(input.tenant_id, input.namespace, fence)',
             '// Do not bound the predecessor on restore.',
             SQLITE_CLOSURE_FENCES, 'preserves pre-closure history through SQLite backup and restore after witness deletion',
             test_backend='pipeline'),
    mutation('pipeline', 'http-report-complete-after-clean-latest-window', 'src/retain-projection.ts',
             '  if (result.session_unresolved_transition_count > 0) {',
             '  if (result.unresolved_transition_count > 0) {',
             PARTIAL_PROJECTION, 'retains the session-wide partial status when the latest flush added no unresolved window'),
]


def docker(*args: str) -> str:
    return subprocess.run(['docker', *args], check=True, capture_output=True, timeout=120, text=True).stdout.strip()


def start_pg(container_name: str) -> dict[str, str]:
    docker('run', '--rm', '--detach', '--name', container_name,
           '--env', 'POSTGRES_PASSWORD=memory_postgres_dev', '--env', 'POSTGRES_DB=agent_memory',
           '--publish', '127.0.0.1::5432',
           '--mount', f'type=bind,source={WORKTREE}/memory-system/infra/init,target=/docker-entrypoint-initdb.d,readonly',
           '--tmpfs', '/var/lib/postgresql/data', PG_IMAGE)
    port = docker('port', container_name, '5432').rsplit(':', 1)[1]
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        try:
            # The entrypoint's initialization instance listens only on its Unix socket.
            docker('exec', container_name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'agent_memory')
            break
        except subprocess.CalledProcessError:
            time.sleep(0.5)
    else:
        raise RuntimeError('The disposable PostgreSQL 17 server did not become ready')
    # Supply only development settings to subprocesses; do not inherit production connection options.
    return {**os.environ, 'MEMORY_PG_CONTAINER': container_name, 'MEMORY_PG_HOST': '127.0.0.1',
            'MEMORY_PG_PORT': port, 'MEMORY_PG_APP_USER': 'memory_app', 'MEMORY_PG_APP_PASSWORD': 'memory_app_dev',
            'MEMORY_PG_MIGRATOR_USER': 'memory_migrator', 'MEMORY_PG_MIGRATOR_PASSWORD': 'memory_migrator_dev',
            'POSTGRES_USER': 'postgres', 'POSTGRES_DB': 'agent_memory'}


def copy_sources(root: Path) -> Path:
    aliases = {}
    for backend in ('embedded', 'pg', 'pipeline'):
        relative = Path(f'packages/experimental/memory-{backend}')
        src = WORKTREE / relative
        dst = root / relative
        for child in ('src', 'tests'):
            shutil.copytree(src / child, dst / child)
        shutil.copy2(src / 'package.json', dst / 'package.json')
        (dst / 'node_modules').symlink_to(src / 'node_modules', target_is_directory=True)
        aliases[f'@moonweaveai/orsus-experimental-memory-{backend}'] = str(dst / 'src/index.ts')
    shutil.copytree(WORKTREE / 'memory-system/infra', root / 'memory-system/infra', ignore=shutil.ignore_patterns('backups'))
    (root / 'node_modules').symlink_to(WORKTREE / 'node_modules', target_is_directory=True)
    config = root / 'vitest.mjs'
    config.write_text(
        "import tsconfigPaths from 'vite-tsconfig-paths'\n"
        "import { defineConfig } from 'vitest/config'\n"
        f"export default defineConfig({{ root: {json.dumps(str(root))}, "
        f"plugins: [tsconfigPaths({{ projects: [{json.dumps(str(WORKTREE / 'tsconfig.base.json'))}] }})], "
        f"resolve: {{ alias: {json.dumps(aliases)} }}, "
        "test: { include: ['packages/**/tests/*.spec.ts'], testTimeout: 30000 } })\n",
        encoding='utf-8',
    )
    return config


def run_test(config: Path, spec: str, test_name: str, env: dict[str, str]) -> tuple[bool, list[str], str]:
    output_path = config.parent / 'test-output.json'
    output_path.unlink(missing_ok=True)
    args = ['pnpm', 'exec', 'vitest', 'run', '--config', str(config), '--maxWorkers=1', '--reporter=json',
            '--outputFile', str(output_path), spec]
    if test_name:
        args += ['-t', test_name]
    result = subprocess.run(args, cwd=WORKTREE, env=env, capture_output=True, text=True, timeout=180)
    if not output_path.is_file():
        return False, [], f'Vitest exited {result.returncode} without a report\n{result.stderr[-2500:]}\n{result.stdout[-2500:]}'
    data = json.loads(output_path.read_text(encoding='utf-8'))
    failed_tests = [test for spec_result in data['testResults'] for test in spec_result['assertionResults']
                    if test['status'] == 'failed']
    messages = [(test['fullName'], message) for test in failed_tests for message in test['failureMessages']]
    failed = [f'{name}: {message.splitlines()[0]}' for name, message in messages
              if message.startswith('AssertionError:') or '__VITEST_REJECTS__' in message or '__VITEST_RESOLVES__' in message]
    passed = result.returncode == 0 and data['numPassedTests'] > 0
    diagnostic = '\n'.join([f'{name}: {message}' for name, message in messages]
                            + [s.get('message', '') for s in data['testResults']]).strip()
    return passed, failed, diagnostic or result.stderr[-2500:]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--report', required=True, type=Path, help='A new output file, created without overwriting prior reports')
    parser.add_argument('--select', action='append', choices=[item.id for item in MUTATIONS], help='Run one mutation. May be repeated.')
    args = parser.parse_args()
    mutations = [item for item in MUTATIONS if args.select is None or item.id in args.select]
    with args.report.open('x', encoding='utf-8') as report, tempfile.TemporaryDirectory(prefix='orsus-storage-') as directory:
        root = Path(directory)
        config = copy_sources(root)
        container_name = f'orsus-storage-{root.name.removeprefix("orsus-storage-")}'
        try:
            originals = {item.file: (root / item.file).read_text(encoding='utf-8') for item in mutations}
            for item in mutations:
                if originals[item.file].count(item.target) != 1:
                    raise RuntimeError(f'{item.id}: expected one source match in {item.file}')
            env = start_pg(container_name)
            print(f'Using disposable PostgreSQL 17 at {env["MEMORY_PG_HOST"]}:{env["MEMORY_PG_PORT"]}', flush=True)
            groups: dict[str, set[str]] = defaultdict(set)
            for item in mutations:
                groups[item.test_file].add(item.test_name)
            for spec, names in groups.items():
                passed, failed, detail = run_test(config, spec, '|'.join(sorted(names)) if '' not in names else '', env)
                if not passed:
                    raise RuntimeError(f'Unmutated baseline failed for {spec}: {failed!r}\n{detail}')
                print(f'Baseline passed: {spec}', flush=True)
            results = []
            for item in mutations:
                path = root / item.file
                original = originals[item.file]
                try:
                    path.write_text(original.replace(item.target, item.replacement, 1), encoding='utf-8')
                    passed, failed, detail = run_test(config, item.test_file, item.test_name, env)
                finally:
                    path.write_text(original, encoding='utf-8')
                status = 'survived' if passed else 'killed' if failed else 'invalid'
                print(f'{item.id}: {status}', flush=True)
                results.append({'id': item.id, 'status': status, 'file': item.file,
                                'test_file': item.test_file, 'evidence': failed or detail})
            killed = sum(result['status'] == 'killed' for result in results)
            json.dump({'unmutated_baselines_passed': True, 'killed': killed, 'total': len(results),
                       'mutations': results}, report, indent=2)
            report.write('\n')
            print(f'{killed}/{len(results)} targeted mutants killed', flush=True)
            return int(killed != len(results))
        finally:
            subprocess.run(['docker', 'rm', '-f', container_name], capture_output=True, timeout=30, check=False)


if __name__ == '__main__':
    raise SystemExit(main())
