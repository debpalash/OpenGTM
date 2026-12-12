import { test } from 'node:test';
import assert from 'node:assert/strict';
import Papa from 'papaparse';
import { parseList, companyHost, auditList, reportCsv, maxBytes } from '../../web/src/lib/clean-list.ts';
import { recipeDestination } from '../src/lib/workspace.ts';

const parse = text => parseList(text, Papa);

test('the first host wins without merging distinct subdomains or malformed inputs', () => {
  const list = parse('\ufeffCompany,Website\r\n"Example, Ltd",https://WWW.Example.com./a\r\nAnother,EXAMPLE.COM?tag=a\r\nStore,shop.example.com\r\nBad,no host\r\nBlank,');
  const report = auditList(list.rows, list.column, [{ domain: 'example.com', name: 'Example' }]);
  assert.deepEqual(report.map(row => [row.host, row.status, row.duplicateOf, row.account?.name]), [
    ['example.com', 'Keep', undefined, 'Example'], ['example.com', 'Duplicate', 1, 'Example'],
    ['shop.example.com', 'Keep', undefined, undefined], [null, 'Review', undefined, undefined], [null, 'Review', undefined, undefined],
  ]);
  assert.equal(companyHost('https://bücher.de/'), 'xn--bcher-kva.de');
  for (const input of ['x@example.com', 'http://a:b@host.com', '127.0.0.1', 'a..b', 'file://example.org', 'exa mple.com', 'bad-.test']) {
    assert.equal(companyHost(input), null, input);
  }
});

test('report preserves multiline text and colliding columns, neutralizes spreadsheet formulas', () => {
  const list = parse('Website;opengtm_host;note;=formula\nexample.org;original;"line one\nline two";"  =SUM(1,2)"');
  const csv = reportCsv(list.headers, auditList(list.rows, 0, []), Papa);
  const { data: [header, row] } = Papa.parse(csv);
  assert.deepEqual(header.slice(0, 5), ['Website', 'opengtm_host', 'note', "'=formula", 'opengtm_host_']);
  assert.deepEqual(row.slice(0, 5), ['example.org', 'original', 'line one\nline two', "'  =SUM(1,2)", 'example.org']);
});

test('bad rows and excessive inputs never yield a partial report', () => {
  assert.equal(parse('Website\na.test').column, 0);
  assert.equal(parse('Company\tSite\nx\ta.test').column, -1);
  for (const csv of ['host', 'x,x\n1,2', 'a,b\nx,y,z', 'a,b\nx,"y', 'x'.repeat(maxBytes + 1), 'Website\n' + 'x.test\n'.repeat(10001)]) {
    assert.throws(() => parse(csv));
  }
});

test('workspace handoff accepts origins only and never turns a recipe into a second parameter', () => {
  assert.equal(recipeDestination('https://gtm.example/', 'a&run=1'), 'https://gtm.example/templates?recipe=a%26run%3D1');
  assert.equal(recipeDestination('http://localhost:3000', 'demo'), 'http://localhost:3000/templates?recipe=demo');
  for (const address of ['javascript:alert(1)', 'http://remote.example', 'https://u:p@x.test', 'https://x.test/callback', 'https://x.test?token=secret', 'https://x.test/#private', '//x.test']) {
    assert.equal(recipeDestination(address, 'demo'), null);
  }
});
