import React from 'react';
import { useActiveCount } from './useQueue';

/** The small live count beside "Queue" in the nav: how many jobs are queued or being made. Nothing while there are none. */
export const QueueNavCount: React.FC = () => {
  const count = useActiveCount();
  if (count === 0) return null;
  return (
    <span className="nav-count">
      <span aria-hidden="true">{count}</span>
      <span className="nav-count-sr">{count === 1 ? ', 1 job in progress' : `, ${count} jobs in progress`}</span>
    </span>
  );
};
