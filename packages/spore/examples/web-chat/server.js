/**
 * A web chat in front of one spore, built on spore-api's routes and nothing else: no import from
 * the runtime, no workspace file read, no event folded. It keeps the API token on the server,
 * stores the conversation in memory where an application would use its database, and relays the
 * running turn to the page as server-sent events.
 *
 * node server.js   with SPORE_API_SOCKET, SPORE_API_TOKEN, SPORE and PLACE in the environment.
 * PLACE is where answers are addressed, as web:demo, of a kind the token's caller serves.
 */

import { readFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { fileURLToPath } from 'node:url'

const PAGE = readFileSync(new URL('page.html', import.meta.url))
const REOPEN_MS = 1000

export function createChat ({ socketPath, token, spore, place }) {
  const base = `/v1/spores/${encodeURIComponent(spore)}`
  const messages = []

  const ask = (method, path, body) => new Promise((resolve, reject) => {
    const sent = request({ socketPath, method, path: base + path, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } }, (answer) => {
      const chunks = []
      answer.on('data', chunk => chunks.push(chunk))
      answer.on('end', () => {
        const bytes = Buffer.concat(chunks)
        if (answer.statusCode >= 400) return reject(Object.assign(new Error(`${method} ${path} answered ${answer.statusCode}`), { status: answer.statusCode, body: bytes.toString() }))
        resolve({ type: answer.headers['content-type'], bytes })
      })
    })
    sent.on('error', reject)
    sent.end(body === undefined ? undefined : JSON.stringify(body))
  })
  const json = async (method, path, body) => JSON.parse((await ask(method, path, body)).bytes)

  const lines = (path, onLine, signal) => new Promise((resolve, reject) => {
    const sent = request({ socketPath, path: base + path, headers: { authorization: `Bearer ${token}` }, signal }, (answer) => {
      let rest = ''
      let told = Promise.resolve()
      answer.setEncoding('utf8')
      answer.on('data', (text) => {
        const parts = (rest + text).split('\n')
        rest = parts.pop()
        for (const part of parts) if (part) told = told.then(() => onLine(JSON.parse(part)))
      })
      answer.on('end', () => told.then(resolve, reject))
      answer.on('error', reject)
    })
    sent.on('error', reject)
    sent.end()
  })

  const deliver = async () => {
    const { outbox } = await json('GET', '/outbox?state=pending')
    for (const { outboxNo, turn } of outbox) {
      await json('POST', `/outbox/${outboxNo}/attempted`)
      messages.push({ from: 'spore', turnNo: turn.turnNo, text: turn.output, ending: turn.ending, files: turn.deliverables })
      await json('POST', `/outbox/${outboxNo}/settled`, {})
    }
  }

  const follow = async (response, signal) => {
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
    const tell = (item) => response.write(`data: ${JSON.stringify(item)}\n\n`)
    while (!signal.aborted) {
      await deliver()
      tell({ messages })
      await lines('/live?follow=true', async (item) => {
        if (item.ended) await deliver()
        tell(item.ended ? { ...item, messages } : item)
      }, signal).catch((err) => { if (!signal.aborted) throw err })
      await new Promise(resolve => setTimeout(resolve, REOPEN_MS))
    }
  }

  const bodyOf = async (incoming) => {
    const chunks = []
    for await (const chunk of incoming) chunks.push(chunk)
    return JSON.parse(Buffer.concat(chunks).toString() || '{}')
  }

  const routes = {
    'GET /': (incoming, response) => response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE),
    'GET /turn': (incoming, response) => {
      const leaving = new AbortController()
      response.on('close', () => leaving.abort())
      return follow(response, leaving.signal)
    },
    'POST /say': async (incoming, response) => {
      const { text } = await bodyOf(incoming)
      messages.push({ from: 'you', text })
      response.writeHead(202, { 'content-type': 'application/json' }).end(JSON.stringify(await json('POST', '/messages', { text, replyTo: place })))
    },
    'POST /continue': async (incoming, response) => response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(await json('POST', '/continue', { replyTo: place }))),
    'POST /stop': async (incoming, response) => response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(await json('POST', '/stop', { replyTo: place }))),
    'GET /file': async (incoming, response, url) => {
      const file = await ask('GET', `/turns/${Number(url.searchParams.get('turn'))}/files?path=${encodeURIComponent(url.searchParams.get('path'))}`)
      response.writeHead(200, { 'content-type': file.type, 'content-disposition': 'attachment' }).end(file.bytes)
    }
  }

  return createServer(async (incoming, response) => {
    const url = new URL(incoming.url, 'http://chat')
    const route = routes[`${incoming.method} ${url.pathname}`]
    if (!route) return response.writeHead(404).end()
    try {
      await route(incoming, response, url)
    } catch (err) {
      if (response.headersSent) return response.end()
      response.writeHead(err.status ?? 502, { 'content-type': 'application/json' }).end(JSON.stringify({ error: err.message }))
    }
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { SPORE_API_SOCKET: socketPath, SPORE_API_TOKEN: token, SPORE: spore, PLACE: place, PORT = '8080' } = process.env
  createChat({ socketPath, token, spore, place }).listen(Number(PORT), '127.0.0.1', () => console.log(`http://127.0.0.1:${PORT}`))
}
