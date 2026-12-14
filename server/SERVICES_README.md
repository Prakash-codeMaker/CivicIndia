# Local prototype services

These services are prototype sidecars. They are not started by the main application unless explicitly run. They bind to `127.0.0.1` by default and require a valid application session for user-specific or administrative operations.

## Start the application authentication service

From the repository root:

```bash
npm run server
```

This starts the authentication, notification, and workflow services. Sign-in creates the session ID expected by protected sidecar routes in the `x-session-id` header.

## Start a sidecar when needed

In separate terminal sessions:

```bash
node server/cv-service.js
node server/routing-engine.js
node server/department-service.js
node server/user-service.js
```

The CV service accepts authenticated multipart image uploads only. It does not fetch caller-supplied image URLs. Uploads are bounded by file-size, file-count, request-rate, and decoded-pixel limits. Its detector is a size-based mock, not a production model.

The routing and department services require admin or matching department roles for assignment reads and mutations. User profile operations are restricted to the authenticated user's own record.

## Verification limitations

The phone, Aadhaar, in-person, and face-comparison endpoints return `503` or `501` until a real, independently validated verification provider is configured. Do not treat the prototype's old pixel-similarity score as identity verification.

## Network exposure

Do not set `SERVICE_HOST=0.0.0.0` on an internet-facing deployment. If a private reverse proxy is required, expose only the proxy, keep sidecar ports private, and retain authentication and role checks. Do not expose the local JSON prototype databases or backups through a static web root.
