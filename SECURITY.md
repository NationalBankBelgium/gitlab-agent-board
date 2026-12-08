# Security policy

## Reporting a vulnerability

Please do not open a public issue for a security problem. Report it privately through GitHub: on the repository's **Security** tab, choose **Report a vulnerability**. Describe the problem, how to reproduce it and its impact. We answer within five working days.

## Scope

The extension runs on the user's computer with the user's privileges. It starts only the GitLab CLI (`glab`), serves its page on `127.0.0.1` behind a random key, and writes to GitLab only a comment that the user confirms on the page. Problems that break one of these boundaries are in scope, for example a way for another local user or a web page to read the board or post a comment, or for issue content to run code in the page.

## Supported versions

Only the latest release receives fixes.
