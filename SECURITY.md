# Security

## Reporting a vulnerability

Please use [private vulnerability reporting](https://github.com/Ethdia27/API-Compare/security/advisories/new) and do not
open a public issue. Describe the impact and how to reproduce it. You will get an answer as soon as a maintainer has
looked at it, and credit in the advisory if you want it.

Only the latest release receives fixes.

## What to expect from APICompare

**Specifications are treated as untrusted input.** Parsing them has limits on nesting, aliases and the number of files.
References are resolved inside the project directory only, and references to URLs are not followed unless you allow it.
Everything from a specification is escaped in reports.

**Configuration files are trusted input.** Plugins named in them are executed. In a pull request, the configuration comes
from the pull request:

- Do not run the Action on `pull_request_target` together with a checkout of the pull request's head. That would give
  code from a fork access to your secrets.
- An author can change thresholds and exceptions in the same pull request. Add the configuration file to `CODEOWNERS` if
  that needs a second pair of eyes, or keep the exceptions on the server, where only editors can add them.

**The server** authenticates with random tokens, of which it stores hashes. Webhook signing secrets are stored as they
are, since they are needed for signing, so protect database backups accordingly. Webhooks to private addresses are
refused unless `ALLOW_PRIVATE_WEBHOOKS` is set. Run the server behind a proxy that terminates TLS.
