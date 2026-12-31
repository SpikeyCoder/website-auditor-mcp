# Notes for Claude Code sessions

## Maintainer documents are kept elsewhere

The release runbook and the notes on the hosted services and marketplace
listings are in the private website-auditor-api repository, in `docs/mcp/`.
Read them there before a release or a deploy, and write new ones there. When a
change here changes what one of them says, update it in the same piece of work.

## Review every PR to convergence, then run /security-review

One review round is not a review. Fixes are written with less scrutiny than
the change they fix, and later rounds keep finding defects in them.

- Open every PR as a draft, and keep it a draft until the steps below are
  done.
- Run `/code-review` on every PR without asking first, and again after every
  round of fixes.
- Repeat until a round comes back with no findings. That clean round is
  convergence; anything short of it is not done.
- A finding judged not worth fixing still counts. Record why in the PR so the
  next round doesn't raise it again, then re-run.
- Then run `/security-review` on the converged head. If it leads to fixes,
  run `/code-review` again until it converges, since the fix is new code.
- Don't mark a PR ready for review, or hand it over as finished, until both
  are done. In the PR, say how many review rounds it took and what each one
  found.

All of the above is subject to the next section, which wins where they
differ.

### This repo is public: review before anything is pushed

Anyone can read everything this repo publishes, drafts, diffs and
force-pushed history included. A weakness that is pushed, described or
located there tells the world where the hosted service is weak.

- A security finding is anything an attacker could use, whichever review
  raised it and whatever it is called: a missing auth or ownership check,
  unescaped output, an unbounded fetch, an exposed secret.
- Review locally, before any push. Run `/code-review` rounds on the
  unpushed branch until one is clean, then `/security-review`, and fix and
  re-review until both are clean. Fold each fix into the unpushed commits
  (amend or squash) so that no commit you push holds the version before the
  fix; the reviews read the branch's net diff and won't see an earlier
  commit. Only then push and open the draft PR. Do the same before every
  later push. Never run either review with `--comment` or `--post`.
- Never describe or locate a security finding anywhere public: a branch
  name, commit message, PR title or description, review comment, issue, or
  code comment. The PR's round record leaves security findings out, and
  about `/security-review` it says only that it ran.
- Stop and tell the user in the session, not on GitHub, if a security
  finding is in code that has already been pushed anywhere, including this
  PR's own branch, or if a secret has been exposed. A secret counts as
  exposed once it has been committed at all, locally included. Don't fix
  it publicly, don't force-push over it, and don't try to close it
  yourself: the user decides how it's fixed and disclosed, and an exposed
  secret has to be revoked or rotated, which removing it doesn't do. Until
  the user says otherwise, the PR stays a draft.

## Clean up breadcrumbs in every review

Every review round, in any repo, also looks for breadcrumbs: anything the
public can read that was written for us.

- **Where to look:** pages, scripts, styles and images as a visitor receives
  them; files inside an app or a published package; source maps; everything in
  a public repo, including PR text and commit messages.
- **What counts:** internal notes and runbooks, ticket and finding numbers,
  internal file paths, setting and table names, security reports, personal
  email addresses, and code comments sent to visitors.
- **What stays:** licence notices, plugin headers, translator notes, lint and
  build directives; ordinary comments and names in source meant to be read (a
  public repo, the WordPress plugin); CLAUDE.md itself, checked like any file.
- **How:** keep comments in the source and take them out in the build. Move
  internal documents to a private repo.
- **When:** one the change adds is fixed before it merges. One that was already
  there is cleaned up too, in a pull request of its own if it is large. Until
  then it is no finding against this one: tell the user and the next round.
  Never rewrite a shared branch's history for it; squash-merge a branch whose
  own commit messages hold one, under a clean message.
- **A secret, committed anywhere, merged or not:** stop and tell the user, so
  it can be replaced. The same for a weakness that is public or deployed.
  Taking the note away doesn't make either safe again.
- **In a public repo's PR,** whatever other rules say: give the number of review
  rounds and any ordinary finding left unfixed, with why. Tell only the user
  about security findings, whichever review found them, what a removed note
  gave away, and which breadcrumbs are left for later.
