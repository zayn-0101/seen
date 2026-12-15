import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseSubtitleSegments, parseVttSegments, parseSubtitleText, parseVtt } from '../lib/subtitle-parse.js'

test('parseSubtitleSegments handles WebVTT blocks, cue settings, multiline and entities', () => {
  const text = ['\uFEFFWEBVTT', '', 'NOTE a comment', 'continues', '', 'STYLE', '::cue { color: white }', '', 'REGION', 'id:top', '', 'intro', '00:00.500 --> 00:02.250 line:90% align:start position:10%', '<v Speaker>Hello &amp; welcome</v>', 'second &lt;line&gt;', '', '00:02.250 --> 00:03.000', '<i>Next</i> {\\an8}cue'].join('\r\n')
  const segments = parseSubtitleSegments(text)
  assert.equal(segments.length, 2)
  assert.deepEqual(segments[0], { start: 0.5, end: 2.25, text: 'Hello & welcome second <line>' })
  assert.deepEqual(segments[1], { start: 2.25, end: 3, text: 'Next cue' })
  assert.equal(parseSubtitleText(text), 'Hello & welcome second <line> Next cue')
})

test('parseSubtitleSegments accepts mm:ss, comma decimals, inline timestamps and br', () => {
  const segments = parseSubtitleSegments('61:30.000 --> 62:00.000\nHello<00:00:01.000> world<br>line two\n')
  assert.equal(segments.length, 1)
  assert.equal(segments[0].start, 3690)
  assert.equal(segments[0].end, 3720)
  assert.equal(segments[0].text, 'Hello world line two')
  const comma = parseSubtitleSegments('1\n00:00:01,200 --> 00:00:02,400\nFirst\n\n2\n00:00:02,400 --> 00:00:03,000\nSecond')
  assert.deepEqual(comma.map((s) => s.text), ['First', 'Second'])
})

test('parseSubtitleSegments deduplicates rolling captions and growing single lines', () => {
  const vtt = ['WEBVTT', '', '00:00:00.000 --> 00:00:02.000', 'Hello world', '', '00:00:00.500 --> 00:00:02.500', 'Hello world', 'Again here', '', '00:00:02.500 --> 00:00:04.000', 'Again here', 'Next line'].join('\n')
  assert.deepEqual(parseVttSegments(vtt).map((s) => s.text), ['Hello world', 'Again here', 'Next line'])
  assert.equal(parseSubtitleText(vtt), 'Hello world Again here Next line')
  const grow = parseSubtitleSegments('00:00:00.000 --> 00:00:01.000\nHello\n\n00:00:01.000 --> 00:00:02.000\nHello world')
  assert.equal(grow.map((s) => s.text).join(' '), 'Hello world')
  assert.equal(parseVtt(vtt), 'Hello world Again here Next line')
})
