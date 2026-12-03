import { useEffect } from 'react';
import { ChangePasswordScreen } from './screens/ChangePasswordScreen';
import { LoginScreen } from './screens/LoginScreen';
import { WorkspaceScreen } from './screens/WorkspaceScreen';
import { useAuth } from './state/auth';

export function App() {
  const status = useAuth((s) => s.status);
  const bootstrap = useAuth((s) => s.bootstrap);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  switch (status) {
    case 'loading':
      return <div className="center muted">Loading…</div>;
    case 'signed-out':
      return <LoginScreen />;
    case 'password-change':
      return <ChangePasswordScreen />;
    case 'signed-in':
      return <WorkspaceScreen />;
  }
}
