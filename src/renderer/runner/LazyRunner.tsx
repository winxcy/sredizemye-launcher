import { lazy, Suspense, type ComponentProps } from 'react';
import { ErrorBoundary } from '../components/ErrorBoundary';
export type { Session } from './Runner';

// Neither the track nor the two rendering backends are needed for the home avatar.
const loadGame = () => import('./Runner').then((module) => ({ default: module.Runner }));
const Game = lazy(loadGame);

export function Runner(props: ComponentProps<typeof Game>) {
  return (
    <ErrorBoundary scope="panel" onReset={props.session.onClose}>
      <Suspense
        fallback={
          <div role="status" className="launcher-toast">
            Загрузка забега…
          </div>
        }
      >
        <Game {...props} />
      </Suspense>
    </ErrorBoundary>
  );
}
