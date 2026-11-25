/**
 * @file src/routes/index.jsx
 * @description Centralized route definitions for LexShift.
 *
 * Uses 'createBrowserRouter' for v6+ performance and clean data-fetching.
 * Auth pages are nested under AuthLayout (no Navbar, no Footer).
 */

import { lazy, Suspense } from 'react';
import { createBrowserRouter, Link } from 'react-router-dom';
import MainLayout from '../layouts/MainLayout';
import Home from '../features/home/Home';

// Auth feature (lazy-loaded to reduce initial bundle size)
const AuthLayout = lazy(() => import('../features/auth/AuthLayout'));
const LoginPage = lazy(() => import('../features/auth/LoginPage'));
const RegisterPage = lazy(() => import('../features/auth/RegisterPage'));
const VerifyOtpPage = lazy(() => import('../features/auth/VerifyOtpPage'));
const ForgotPasswordPage = lazy(() => import('../features/auth/ForgotPasswordPage'));
const ResetPasswordPage = lazy(() => import('../features/auth/ResetPasswordPage'));

const withSuspense = (Component) => (
  <Suspense fallback={<div className="min-h-screen bg-background" />}>
    <Component />
  </Suspense>
);

const NotFoundPage = () => (
  <div className="min-h-screen bg-background text-white flex flex-col items-center justify-center px-6 text-center">
    <h1 className="text-4xl font-bold mb-3">404 — Page Not Found</h1>
    <p className="text-white/70 mb-6">The page you requested does not exist.</p>
    <Link
      to="/"
      className="px-5 py-2.5 rounded-lg bg-primary text-white font-semibold hover:opacity-90 transition"
    >
      Back to Home
    </Link>
  </div>
);

const router = createBrowserRouter([
  // ─── Main App (with Navbar) ────────────────────────────────────
  {
    path: '/',
    element: <MainLayout />,
    children: [
      {
        index: true,
        element: <Home />,
      },
    ],
  },

  // ─── Auth Pages (no Navbar, dark glass layout) ─────────────────
  {
    element: withSuspense(AuthLayout),
    children: [
      { path: '/login', element: withSuspense(LoginPage) },
      { path: '/register', element: withSuspense(RegisterPage) },
      { path: '/verify-otp', element: withSuspense(VerifyOtpPage) },
      { path: '/forgot-password', element: withSuspense(ForgotPasswordPage) },
      { path: '/reset-password', element: withSuspense(ResetPasswordPage) },
    ],
  },

  // ─── Fallback 404 ──────────────────────────────────────────────
  {
    path: '*',
    element: <NotFoundPage />,
  },
]);

export default router;
