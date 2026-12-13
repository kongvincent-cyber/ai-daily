"""Deploy the active encrypted App and its history without unpacking superseded blobs."""
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess

CATALOG = 'research/indexes/catalog.enc'
REVISION = re.compile(r'research/indexes/[0-9a-f]{64}\.enc')


def checksum(path):
    if path.is_symlink() or not path.is_file():
        raise ValueError('Missing or unsafe deployment dependency: ' + str(path))
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def retained_research(root):
    # The authenticated publisher binds the allowlist to the exact catalog
    # ciphertext. A legacy publisher must never make us guess its current path.
    proof = root / '.github/pages-research.json'
    if not proof.exists():
        return None
    index = json.loads(proof.read_text())
    if index['schema'] != 1 or index['catalog_sha256'] != checksum(root / CATALOG):
        print('::warning::Unbound research catalog. Retaining every research revision.')
        return None
    rows = index['revisions']
    if not 1 <= len(rows) <= 2:
        raise ValueError('Expected a current research revision and optional predecessor')
    result = {}
    for row in rows:
        name = 'research/indexes/' + row['revision'] + '.enc'
        if not REVISION.fullmatch(name) or name in result:
            raise ValueError('Invalid research revision')
        result[name] = row['sha256']
    return result


def build(root):
    def git(*args, **kw):
        return subprocess.check_output(['git', *args], cwd=root, text=True, **kw)

    out = root / '_site'
    if out.exists():
        raise ValueError('Fresh output directory required')
    retained = json.loads((root / '.github/pages-retained-reports.json').read_text())
    reports = json.loads((root / 'reports/manifest.json').read_text())['reports']
    proof = {}
    for row in retained + reports:
        name = row['path']
        if not re.fullmatch(r'reports/[a-zA-Z0-9_.-]+\.enc', name):
            raise ValueError('Unsafe report dependency: ' + name)
        if proof.setdefault(name, row['sha256']) != row['sha256']:
            raise ValueError('Conflicting hashes: ' + name)
    report_count = len(proof)
    research = retained_research(root)
    proof.update(research or {})
    tracked = sorted(filter(None, git('ls-files', '-z').split('\0')))
    omitted = [n for n in tracked if n.startswith('reports/') and n.endswith('.enc') and n not in proof]
    archives = [n for n in tracked if research and REVISION.fullmatch(n) and n not in research]
    excluded = set(omitted + archives)
    if git('config', '--default', 'false', '--bool', 'core.sparseCheckout').strip() == 'true':
        # Materialize all required assets in one partial-clone transaction.
        if any(not re.fullmatch(r'[A-Za-z0-9_./-]+', n) for n in excluded):
            raise ValueError('Nonliteral sparse checkout pattern')
        patterns = ['/*', *('!/' + n for n in sorted(excluded))]
        git('sparse-checkout', 'set', '--no-cone', '--stdin', input='\n'.join(patterns) + '\n')
    copied = {}
    for name in tracked:
        if name.startswith('.github/') or name == 'README.md' or name in excluded:
            continue
        source = root / name
        if source.is_symlink() or not source.is_file():
            raise ValueError('Unexpected source type: ' + name)
        target = out / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
        copied[name] = checksum(target)
    for name, expected in proof.items():
        if copied.get(name) != expected:
            raise ValueError('Missing or altered encrypted dependency: ' + name)
    for name in ['index.html', 'latest.enc', 'manifest.json', 'history.enc', 'series.enc',
                 'live_baseline.enc', CATALOG, 'reports/manifest.json']:
        if name not in copied:
            raise ValueError('Missing deployment dependency: ' + name)
    manifest = json.loads((out / 'manifest.json').read_text())
    for day in manifest['dates']:
        if 'data/' + day + '.enc' not in copied:
            raise ValueError('Missing historical snapshot: ' + day)
    summary = dict(source_commit=git('rev-parse', 'HEAD').strip(), files=len(copied),
                   bytes=sum((out / p).stat().st_size for p in copied),
                   retained_report_count=report_count, historical_snapshots=len(manifest['dates']),
                   retained_research_revisions=sum(bool(REVISION.fullmatch(n)) for n in copied),
                   omitted_research_count=len(archives))
    result = dict(summary, omitted_superseded_reports=omitted, sha256=copied)
    (root / 'pages-build-proof.json').write_text(json.dumps(result, indent=2))
    print(json.dumps(summary))
    if summary['bytes'] >= 800_000_000:
        print('::warning::Pages payload over 800 MB. Review archive capacity before the 1 GB limit.')
    return result


if __name__ == '__main__':
    build(Path.cwd())
