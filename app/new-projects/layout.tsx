import { after } from 'next/server';
import { syncIfStale } from '@/lib/mappingg/auto';

// Whenever these pages are (re)generated, top up the Mappingg copy in the background
// (at most once every 10 minutes; see lib/mappingg/auto.ts).
export default function NewProjectsLayout({ children }: { children: React.ReactNode }) {
  after(() => syncIfStale());
  return <>{children}</>;
}
