import { useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Link, NavLink, Outlet, ScrollRestoration } from 'react-router';
import { RequestError, request, useMe } from './api.js';
import { Button, Empty, Field, Problem } from './ui/basics.js';

export function Layout() {
  const me = useMe();
  const client = useQueryClient();
  if (me.error instanceof RequestError && me.error.status === 401) return <SignIn />;
  if (me.error) {
    return (
      <main className="page">
        <Problem error={me.error} />
      </main>
    );
  }
  if (!me.data) return null;
  const signOut = async (): Promise<void> => {
    await request('DELETE', '/session');
    client.clear();
    await client.invalidateQueries();
  };
  return (
    <>
      <a className="skip" href="#content">
        Skip to the content
      </a>
      <header className="topbar">
        <Link to="/" className="brand">
          APICompare
        </Link>
        <nav aria-label="Main">
          <NavLink to="/" end>
            Projects
          </NavLink>
          <NavLink to="/rules">Rules</NavLink>
          <NavLink to="/settings">Settings</NavLink>
        </nav>
        <p className="account">
          <span className="team">{me.data.team.name}</span>
          <span className="muted">
            {me.data.name}, {me.data.role}
          </span>
          <Button variant="quiet" onClick={signOut}>
            Sign out
          </Button>
        </p>
      </header>
      <main className="page" id="content">
        <Outlet />
      </main>
      <ScrollRestoration />
    </>
  );
}

function SignIn() {
  const client = useQueryClient();
  const [token, setToken] = useState('');
  const [error, setError] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setBusy(true);
    try {
      await request('POST', '/session', { token });
      await client.invalidateQueries();
    } catch (cause) {
      setError(cause as Error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="sign-in">
      <h1>APICompare</h1>
      <p className="muted">See what changed between two versions of an API, and whom it breaks.</p>
      <form onSubmit={submit}>
        <Field label="Access token" hint="An administrator of your team can create one under Settings.">
          <input
            type="password"
            autoComplete="current-password"
            required
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        </Field>
        <Problem error={error} />
        <Button type="submit" variant="primary" busy={busy}>
          Sign in
        </Button>
      </form>
    </main>
  );
}

export function NotFound() {
  return (
    <Empty title="This page does not exist">
      <Link to="/">Go to the projects</Link>
    </Empty>
  );
}
