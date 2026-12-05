// What CVT keeps of a prompt: at most its first 200 characters, with secrets masked first. Tool output and file
// contents are never passed here and never stored.
//
// The masker is adapted from claude-effort-guard (hooks/detect.mjs: redactCommand),
// Copyright (c) 2026 Stefano Chieli, MIT License; see THIRD_PARTY.md.
// Changes: it masks prose too (`password: x`, `şifre x`, private key blocks), more key shapes (sk-proj-, sk_live_,
// rk_live_, hf_, pypi-), and it masks before the cut, so a secret that crosses the 200-character line is masked whole.

/** The most of a prompt the decision log keeps. */
export const EXCERPT_CHARS = 200
/** Only the start of a prompt is ever kept, so only that much is looked at (the masker's cost grows fast). */
const REDACT_INPUT_CHARS = 2000

// A secret value: a quoted string or a bare word; a bare one stops at `&` so a URL query keeps its other parameters.
const VALUE = String.raw`(?:"[^"]*"|'[^']*'|[^\s&"']+|\S+)`

/** Masks tokens, keys, passwords and URL credentials in `text` (`***` in their place). */
export function redact(text: string): string {
  return text
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '***')
    .replace(new RegExp(String.raw`\b([\w.-]*(?:TOKEN|KEY|SECRET|PASS|PASSWORD|PASSWD|PWD|AUTH|CREDENTIAL)[\w.-]*)=${VALUE}`, 'gi'), '$1=***')
    .replace(/\b(Bearer)\s+[\w.~+/=-]+/gi, '$1 ***')
    .replace(/\b(Basic|Token|token)\s+(?=\S*[\d+/=])[\w.~+/=-]{8,}/g, '$1 ***')
    .replace(/:\/\/[^/\s:@]+:[^@\s]+@/g, '://***@')
    .replace(/:\/\/(?:gh[pousr]_|github_pat_|glpat-|npm_|xox[abp]-)[\w-]*@/g, '://***@')
    .replace(/\b(?:gh[pousr]_|github_pat_|glpat-|npm_)[A-Za-z0-9_-]{20,}|\b(?:xox[abprs]-|sk-ant-)[\w-]{6,}|\bsk-[A-Za-z0-9]{20,}|\bAKIA[A-Z0-9]{16}\b|\bAIza[\w-]{30,}|\beyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]*/g, '***')
    // More vendors' key shapes: OpenAI project / service keys, Stripe live and test keys, Hugging Face, PyPI.
    .replace(/\bsk-(?:proj|svcacct|admin)-[\w-]{10,}|\b[sr]k_(?:live|test)_[A-Za-z0-9]{10,}|\bhf_[A-Za-z0-9]{20,}|\bpypi-[\w-]{20,}/g, '***')
    .replace(new RegExp(String.raw`(--?(?:password|passwd|token|secret|api-?key|auth|pwd)(?:=|\s+))${VALUE}`, 'gi'), '$1***')
    .replace(/(\bsshpass\s+-p\s*)\S+/g, '$1***')
    .replace(/(\bdocker\s+login\b[^|;&\n]*?\s-p\s+)\S+/g, '$1***')
    .replace(/(\b(?:mysql|mysqldump|mariadb)\b[^|;&\n]*?\s-p)(?!\s|$)\S+/g, '$1***')
    .replace(/\b(_auth(?:Token)?|aws_secret_access_key|aws_session_token)(\s+)\S+/gi, '$1$2***')
    .replace(/(\\?"(?:password|passwd|pass|secret|token|api[_-]?key|access[_-]?token|client[_-]?secret)\\?"\s*:\s*)\\?"[^"\\]*\\?"/gi, '$1"***"')
    .replace(/(\s(?:-u|--user)(?:=|\s+))[^\s:]+:\S+/g, '$1***')
    .replace(/(\b(?:authorization|x-[\w-]*|api-?key|auth-?token|access-?token)\s*:\s*)[^\s"']+/gi, '$1***')
    // Prose: "password: hunter2", "şifre: x", "parolam abc123", "token is abc".
    .replace(/(\b(?:password|passwd|passphrase|pwd|secret|token|api ?key)\b(?:\s*[:=]\s*|\s+is\s+))[^\s"',;]+/gi, '$1***')
    .replace(/((?:şifre|parola)(?:m|si|sı|n)?(?:\s*[:=]\s*|\s+(?:şu|is)?\s*))[^\s"',;]+/giu, '$1***')
}

/** The part of a prompt the log keeps: masked, then cut to `EXCERPT_CHARS` without splitting a surrogate pair. */
export function excerpt(text: string, max = EXCERPT_CHARS): string {
  const masked = redact(text.slice(0, REDACT_INPUT_CHARS))
  if (masked.length <= max) return masked
  let end = max
  const c = masked.charCodeAt(end - 1)
  if (c >= 0xd800 && c <= 0xdbff) end--
  return masked.slice(0, end)
}
