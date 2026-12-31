const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')
const dns = require('node:dns').promises
const https = require('node:https')
const { Readable } = require('node:stream')
const original = require.extensions['.ts']
require.extensions['.ts'] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 },
}).outputText, file)
const { webTarget, readWeb, pageExcerpt, publicAddress, searchResults } = require('../src/web-tools.ts')
require.extensions['.ts'] = original

test('web targets reject private names, literal addresses, secrets and non-HTTPS destinations', () => {
  for (const url of ['file:///etc/passwd', 'http://example.org', 'https://127.0.0.1/', 'https://127.1', 'https://[::1]',
    'https://localhost', 'https://metadata.google.internal', 'https://foo.local', 'https://example.org:8900',
    'https://user:pw@example.org', 'https://example.org?q=1&api_key=foo', 'https://example.org/?access_token=secret']) {
    assert.throws(() => webTarget('web_fetch', { url }), url)
  }
  for (const query of ['   ', 'a\nb', 'token=private', 'a'.repeat(257)]) assert.throws(() => webTarget('web_search', { query }))
  const query = 'Tabby 终端 & SSH'
  assert.equal(webTarget('web_search', { query }).searchParams.get('q'), query)
  assert.equal(webTarget('web_search', { query, source: 'wikipedia' }).hostname, 'zh.wikipedia.org')
  assert.equal(webTarget('web_fetch', { url: 'https://Example.org/docs#section' }).href, 'https://example.org/docs')
})

test('address policy rejects mixed answers, special addresses, mapped local and metadata addresses', () => {
  for (const ip of ['127.1.2.3', '10.0.0.2', '100.100.100.200', '192.168.31.101', '169.254.169.254', '172.17.0.1',
    '198.18.1.15', '192.0.2.1', '::1', '::ffff:127.0.0.1', 'fc00::9', 'fe80::1', '2001:db8::1', '64:ff9b::1']) {
    assert.throws(() => publicAddress(['1.1.1.1', ip]), /not public/, ip)
  }
  assert.equal(publicAddress(['2606:4700:4700::1111']), '2606:4700:4700::1111')
})

test('search extracts HTTPS results with snippets and unwraps DuckDuckGo links without executing HTML', () => {
  const row = '<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fdocs">Docs &amp; API</a>' +
    '<a class="result__snippet"><b>Stable</b> release<script>never execute this</script></a>'
  const html = '<a class="result__a" href="http://localhost/">skip me</a>' + row + row +
    '<a class="result__a" href="https://example.org/more">More</a>'
  assert.deepEqual(searchResults(html, 1), [{ title: 'Docs & API', snippet: 'Stable release', url: 'https://example.org/docs' }])
  assert.equal(searchResults(html).length, 2)
  assert.throws(() => searchResults('<html>challenge</html>'), /DuckDuckGo/)
})

test('web extraction uses readable static content and the next excerpt is bounded', () => {
  const content = '<title>Release</title><body><nav>Menu</nav><main><script>secret</script><style>junk</style>' +
    '<section hidden>invisible</section><h1>Feature</h1><p>' + 'x'.repeat(10500) + '</p></main><footer>extra</footer>'
  const first = pageExcerpt({ mime: 'text/html', content })
  assert.equal(first.title, 'Release')
  assert.match(first.content, /^Feature\nx+$/)
  assert.equal(first.nextStart, 10000)
  const next = pageExcerpt({ mime: 'text/html', content }, first.nextStart)
  assert.equal(first.content + next.content, 'Feature\n' + 'x'.repeat(10500))
  assert.equal(next.nextStart, null)
})

function response (text, statusCode = 200, headers = {}) {
  return Object.assign(Readable.from([Buffer.from(text)]), { statusCode, headers: { 'content-type': 'text/plain', ...headers } })
}
function fetchPage (signal = new AbortController().signal) {
  const args = { url: 'https://example.org/doc?lang=zh' }
  return readWeb('web_fetch', webTarget('web_fetch', args), args, signal)
}
test('search uses only the selected source and reports a challenge without treating it as evidence', async t => {
  t.mock.method(dns, 'lookup', async () => [{ address: '1.1.1.1' }])
  const services = []
  t.mock.method(https, 'get', (options, done) => {
    services.push(options.servername)
    if (options.servername === 'api.github.com') {
      done(response(JSON.stringify({ items: [{ full_name: 'test/project', html_url: 'https://github.com/test/project', description: 'Repo' }] })))
    } else if (options.servername === 'en.wikipedia.org') {
      done(response(JSON.stringify({ query: { search: [{ title: 'Test page', snippet: 'A <b>test</b>' }] } })))
    } else done(response('Rate limited', 202))
    return new (require('node:events').EventEmitter)()
  })
  const find = async source => {
    const args = { query: 'test', source }
    const result = await readWeb('web_search', webTarget('web_search', args), args, new AbortController().signal)
    return JSON.parse(result).results
  }
  await assert.rejects(find('web'), /202.*DuckDuckGo unavailable/)
  assert.deepEqual(await find('github'), [{ title: 'test/project', url: 'https://github.com/test/project', snippet: 'Repo' }])
  assert.deepEqual(await find('wikipedia'), [{ title: 'Test page', url: 'https://en.wikipedia.org/wiki/Test_page', snippet: 'A test' }])
  assert.deepEqual(services, ['html.duckduckgo.com', 'api.github.com', 'en.wikipedia.org'])
})
test('no socket opens for mixed DNS answers or a cancelled lookup', async t => {
  const lookup = t.mock.method(dns, 'lookup', async () => [{ address: '1.1.1.1' }, { address: '127.0.0.1' }])
  const get = t.mock.method(https, 'get', () => assert.fail('unexpected request'))
  await assert.rejects(fetchPage(), /not public/)
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(fetchPage(controller.signal), /Cancelled/)
  assert.equal(lookup.mock.callCount(), 1)
  assert.equal(get.mock.callCount(), 0)
})
test('HTTPS pins a checked IP, sends no authentication and never follows a redirect implicitly', async t => {
  t.mock.method(dns, 'lookup', async () => [{ address: '1.1.1.1' }])
  const responses = [
    response('verified'),
    response('', 302, { location: '/new' }),
    response('', 302, { location: 'https://169.254.169.254/' }),
    response('x', 200, { 'content-type': 'application/octet-stream' }),
    response('x'.repeat(2097153)),
  ]
  const get = t.mock.method(https, 'get', (options, done) => {
    assert.equal(options.hostname, '1.1.1.1')
    assert.equal(options.servername, 'example.org')
    assert.equal(options.rejectUnauthorized, true)
    assert.equal(options.headers.host, 'example.org')
    assert.equal(options.headers.authorization, undefined)
    assert.equal(options.headers.cookie, undefined)
    assert.equal(options.path, '/doc?lang=zh')
    done(responses.shift())
    return new (require('node:events').EventEmitter)()
  })
  assert.equal(JSON.parse(await fetchPage()).content, 'verified')
  assert.equal(JSON.parse(await fetchPage()).redirect, 'https://example.org/new')
  await assert.rejects(fetchPage(), /public HTTPS/)
  await assert.rejects(fetchPage(), /Unsupported/)
  await assert.rejects(fetchPage(), /size limit/)
  assert.equal(get.mock.callCount(), 5)
})
test('a proxy placeholder is never dialed and only a public hostname reaches DNS over HTTPS', async t => {
  t.mock.method(dns, 'lookup', async () => [{ address: '198.18.2.3' }])
  const calls = []
  t.mock.method(https, 'get', (options, done) => {
    calls.push(options)
    done(options.servername === 'dns.google'
      ? response(JSON.stringify({ Status: 0, Answer: [{ type: 1, data: '1.1.1.1' }] }))
      : response('verified'))
    return new (require('node:events').EventEmitter)()
  })
  assert.equal(JSON.parse(await fetchPage()).content, 'verified')
  assert.deepEqual(calls.map(o => o.hostname), ['8.8.8.8', '1.1.1.1'])
  assert.equal(calls[0].path, '/resolve?name=example.org&type=A')
})
