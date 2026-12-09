# Security policy

Please report security problems privately, through GitHub's "Report a
vulnerability" button on this repository's Security tab, rather than in a
public issue. We aim to reply within a week.

## What Textwin does to protect student work

- LTI 1.3 launches are checked against the LMS's published keys, with issuer,
  audience, authorized party, nonce, deployment ID, LTI version and token age
  all verified. Each login state works once and for ten minutes.
- Pages inside the LMS are reached with a random launch token that expires
  (4 hours by default). Only a keyed hash of it is stored, it is left out of
  logs, and pages send no referrer. Pages can only be framed by the registered
  LMS addresses (Content-Security-Policy `frame-ancestors`).
- Every page and query is limited to the launch's own LMS, course and
  assignment. Students can only see their own work; only teachers (instructors,
  teaching assistants, content developers, administrators) see the report.
- Student text, links, file names and files are encrypted with AES-256-GCM.
  Fingerprints are HMAC-SHA-256 with a key derived from `TEXTWIN_SECRET`.
- Uploaded files are only read, never run: PDF.js with scripting and font
  loading off, a size-limited ZIP reader for Office files, and size and count
  limits on uploads.
- Textwin's own RS256 signing keys are generated on the server, stored
  encrypted and can be rotated from the admin page.
- The admin pages need a password, are rate limited, use a `SameSite=Strict`
  cookie, refuse cross-site posts and can't be framed.
- Admin and teacher actions are recorded in an audit log that holds no student
  work and no names.
