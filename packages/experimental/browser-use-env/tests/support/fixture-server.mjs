// Local fixture site: echoes the request's Cookie header so a browser shows which cookies it sent.
import { createServer } from 'node:http'

const port = Number(process.argv[2])
createServer((request, response) => {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  response.end(`<!doctype html><title>fixture</title><body><pre id="cookie">${request.headers.cookie ?? 'none'}</pre></body>`)
}).listen(port, '127.0.0.1')
