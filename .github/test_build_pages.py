"""Exercise the actual partial checkout and verify the encrypted dependency set."""
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

from build_pages import build, CATALOG


class PagesTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.names = ['research/indexes/' + c * 64 + '.enc' for c in 'abc']
        self.current, self.old, self.older = self.names
        self.report = 'reports/premarket-2026-12-11-0000000000000000.enc'
        self.extra = 'reports/premarket-2026-12-11-0000000000000001.enc'
        for name in ['index.html','latest.enc','history.enc','series.enc','live_baseline.enc',
                     'data/20261211.enc', self.report, self.extra, CATALOG, *self.names]:
            self.write(name, name)
        self.write('manifest.json', json.dumps({'dates':['20261211']}))
        self.write('.github/pages-retained-reports.json', '[]')
        self.write('reports/manifest.json', json.dumps({'reports':[
            {'path':self.report, 'sha256':self.sha(self.report)}]}))
        self.write('.github/pages-research.json', json.dumps({
            'schema':1, 'catalog_sha256':self.sha(CATALOG),
            'revisions':[{'revision':Path(n).stem,'sha256':self.sha(n)} for n in self.names[:2]]}))
        self.git('init', '-q')
        self.git('add', '.')
        self.git('-c','user.name=test','-c','user.email=test@example.invalid','commit','-qm','fixture')

    def git(self,*args):
        subprocess.run(['git', *args], cwd=self.root, check=True)

    def write(self,name,value):
        path = self.root / name
        path.parent.mkdir(parents=True,exist_ok=True)
        path.write_text(value)

    def sha(self,name):
        return hashlib.sha256((self.root/name).read_bytes()).hexdigest()

    def test_sparse_keeps_active_previous_reports_and_history(self):
        self.git('sparse-checkout','set','--no-cone','/*','!/reports/*.enc',
                 '!/research/indexes/*.enc','/research/indexes/catalog.enc')
        self.assertFalse((self.root/self.report).exists())
        result = build(self.root)
        for name in [self.old, self.current, self.report, CATALOG, 'data/20261211.enc']:
            self.assertEqual(result['sha256'][name], self.sha(name))
        for name in [self.older,self.extra]:
            self.assertNotIn(name,result['sha256'])
            self.assertFalse((self.root/name).exists())
            self.git('cat-file','-e','HEAD:'+name)

    def test_catalog_from_legacy_publisher_does_not_drop_any_revisions(self):
        self.write(CATALOG,'another encrypted catalog')
        self.assertEqual(build(self.root)['retained_research_revisions'],3)

    def test_corrupt_active_revision_blocks_build(self):
        self.write(self.current,'bad')
        with self.assertRaisesRegex(ValueError,'altered'):
            build(self.root)

    def test_corrupt_report_blocks_build(self):
        self.write(self.report,'bad')
        with self.assertRaisesRegex(ValueError,'altered'):
            build(self.root)

    def test_missing_history_blocks_build(self):
        self.git('rm','-q','data/20261211.enc')
        with self.assertRaisesRegex(ValueError,'Missing historical'):
            build(self.root)


if __name__ == '__main__':
    unittest.main()
