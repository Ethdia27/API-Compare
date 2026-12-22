# @apicompare/server

Server and dashboard of [APICompare](https://github.com/Ethdia27/API-Compare): keeps the versions of your APIs, compares candidates and shows the results.

```bash
DATABASE_URL=pglite:./data npx @apicompare/server create-team --name "My team"
```

```bash
DATABASE_URL=pglite:./data npx @apicompare/server
```

The first command prints a token to sign in with at <http://localhost:3000>. For anything beyond a trial, use PostgreSQL or the
container image.

Documentation: [Server](https://github.com/Ethdia27/API-Compare/blob/main/docs/server.md)

MIT licence
