import '../styles.css';
import { SessionProvider } from './contexts/session-context';
import { HomePage } from './pages/home-page';

export function App() {
  return (
    <SessionProvider>
      <HomePage />
    </SessionProvider>
  );
}

export default App;
