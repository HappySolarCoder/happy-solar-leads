import ChangePasswordClient from './ChangePasswordClient';

// Static export cannot await searchParams. Production is a build-time flag.
// The client reads ?preview=forced itself, and only outside production.
export default function ChangePasswordPage() {
  return <ChangePasswordClient production={process.env.VERCEL_ENV === 'production'} />;
}
