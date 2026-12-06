# Security

## Supported versions

Only the 0.1.x line receives security fixes.

## Reporting a vulnerability

Do not open a public issue for a security problem.
Use GitHub's "Report a vulnerability" button on the repository's Security tab. That sends the report privately to the maintainers.

Include what you found, the steps to reproduce it, and which part of the studio it affects (the studio server, the MCP server, or the browser pages).

## Threat model

Anime Bones Studio is a local tool for one person working on one computer.

- The studio server runs inside the Vite dev server. It is meant to be reached on localhost only.
- It runs ffmpeg, Python workers and local model programs with the permissions of the user who started it.
- It holds API keys for ElevenLabs, OpenAI and fal.ai. Using a key spends money on that account.
- The studio has no sign-in. Anything that can reach its port can call it, including other programs on the same computer.

## What the studio does to protect keys

- Keys typed into Settings are saved to `studio-settings.json`, in the same folder as the database. They are not stored in the database, so database backups do not contain them. The file is plain JSON. It is not encrypted.
- A key from an environment variable or a keys file is not copied into the settings file.
- Keys are read only by the code that sends requests to the service they belong to.
- Before a log entry is written, known key values and key-shaped strings are replaced with `[redacted]`, and fields with names such as `apiKey`, `token` or `secret` are redacted.
- The Settings page shows where a key comes from and its last four characters. It never shows the whole key.
- A keys file is read only for the line named in Settings. Nothing else from that file is kept or shown.

## What the studio does to limit a caller

The page and an AI agent connected through MCP can both ask the studio to read files and call services. An agent that has read untrusted text (a web page, a document, a file name) can be steered, so the studio checks what it is asked to do.

- **Files.** A guide video, depth or mask pass, reference picture or voice sample named by a caller must be inside `assets/` or `exports/` (links are followed before the check). Other folders can be allowed with `ANIME_BONES_EXTRA_MEDIA_ROOTS`. Reference pictures must be PNG, JPEG or WebP by content, and a voice sample must be a real audio file. See `server/safePaths.ts`.
- **The OpenAI key.** The saved key is sent only to the address set in Settings (or `OPENAI_BASE_URL`). A call that names another address must bring its own key.
- **The fal.ai key.** It is sent only to addresses under `fal.run`, including when a status address is read back from a job file on disk.
- **Local engines.** A ComfyUI or local speech address named by a caller must be localhost. An address set in the environment by the owner is trusted.
- **Downloads.** A picture or video address returned by a service is fetched only over https. The host name is resolved first and refused if any of its addresses is on this computer or a private network, and each redirect is checked the same way (`fetchPublicHttps` in `server/safePaths.ts`).
- **Requests from web pages.** The data routes refuse a Host name that is not localhost, a numeric address or a name in Vite's `server.allowedHosts`, which stops a web page whose name has been re-pointed at this computer. Uploads to the editor are refused from another origin. The data API only accepts JSON, which another origin cannot send without permission the studio never gives. The Stable Audio worker applies the same Host, Origin and JSON rules and only writes `.wav` files.
- **Request size.** A request body is limited to 256 MB.
- **Errors.** Error text from a service is scrubbed of key-shaped strings before it is shown, and error replies carry no stack trace.
- **ffmpeg.** Every media input is opened with the `file` protocol only, and every child process is started with an argument list, never through a shell.
- **Agent tools.** Tools that replace a lot of data take a database backup first.

Known limits: the address check and the fetch are two steps, so a name whose address changes between them is not caught; and any program running as the same user can reach the studio's port and its files.

## What you should do

- Keep the studio on localhost. Do not expose its port through a tunnel, a proxy, or a `--host` setting that listens on other addresses.
- Do not commit `studio-settings.json`, `.env` files, the database, or the `logs/` folder. The `.gitignore` already excludes them.
- Set spending limits with ElevenLabs, OpenAI and fal.ai, and check them regularly.
- Only point `OPENAI_BASE_URL` or the service address in Settings at a service you trust. The OpenAI key is sent to that address.
- If you connect an AI agent, give it only the material you want it to act on. The checks above limit what a steered agent can send out of the studio, but an agent can still change or delete the project's own data (backups are taken before destructive tools).
- Keep keys in a file outside the repository (`~/.anime-bones/keys.env`) or in `.env`, which is ignored by git.
- Check log lines for keys before you share them in an issue.
