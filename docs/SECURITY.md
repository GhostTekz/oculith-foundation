# Security

## Reporting a vulnerability

Please report security problems privately, through GitHub's private
vulnerability reporting for this repository:

1. Open the [Security tab of GhostTekz/oculith-foundation](https://github.com/GhostTekz/oculith-foundation/security).
2. Choose **Report a vulnerability** and describe the problem, the affected
   version (Oculith ▸ About shows it) and how to reproduce it.

Do not open a public issue or pull request for a vulnerability before it is
fixed. Reports are answered in the same advisory, and a fix is released as a
normal release; installed release builds pick it up through the
[update check](GUIDE.md#updates).

## Scope

In scope is the editor in this repository and the installers on the
[releases page](https://github.com/GhostTekz/oculith-foundation/releases), for
example:

- a PDF, add-on file, tool set or other imported file that makes the app run
  code, write outside the place the user chose, or crash in a way that loses
  data;
- the local AI link (MCP) listening while it is off in Preferences, accepting
  a call from another computer or a call without its token, or making a
  change or reading a file the app was not given without the approval the
  [add-on tools](ADDON-TOOLS.md#who-may-call-and-what-is-asked) page
  describes (that page also names the two routes that work differently: the
  development route, and the route for agents an add-on starts);
- the update check accepting an update that is not signed with the release
  key.

Out of scope: problems in a third-party component that are already public
upstream (report those to the project concerned; see [Credits](CREDITS.md)),
and the behaviour of an add-on you installed, which runs with the editor's
rights by design ([Add-ons](ADDONS.md)).

## Supported versions

Only the latest release is supported. Fixes are not back-ported.
