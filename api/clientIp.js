// Whose address a rate limit counts against.
//
// The website calls /api on its own domain and Vercel forwards it here, so
// req.ip for a web visitor is a Vercel address shared with strangers.
// Cloudflare, in front of Vercel, knows the real one (cf-connecting-ip), but
// this server's own address is public and anyone can send that header. So it
// counts only next to a secret that Cloudflare adds to each request
// (x-ck-edge), the same as EDGE_SHARED_SECRET here. Without the env var,
// everything uses req.ip.

import crypto from 'node:crypto'
import { isIP } from 'node:net'

const MIN_SECRET_LENGTH = 16

/** Whether EDGE_SHARED_SECRET is set to something long enough to trust. */
export function edgeSecretConfigured(secret = process.env.EDGE_SHARED_SECRET) {
  return typeof secret === 'string' && secret.length >= MIN_SECRET_LENGTH
}

// Hashed first: timingSafeEqual needs equal lengths, and a length check of
// its own would tell a caller how long the secret is.
function sameSecret(a, b) {
  const digest = s => crypto.createHash('sha256').update(s).digest()
  return crypto.timingSafeEqual(digest(a), digest(b))
}

/** The visitor's address: Cloudflare's word for it if proven, else req.ip. */
export function clientIp(req, secret = process.env.EDGE_SHARED_SECRET) {
  if (!edgeSecretConfigured(secret)) return req.ip
  const sent = req.headers['x-ck-edge']
  if (typeof sent !== 'string' || !sameSecret(sent, secret)) return req.ip
  const address = String(req.headers['cf-connecting-ip'] || '').trim()
  return isIP(address) ? address : req.ip
}
