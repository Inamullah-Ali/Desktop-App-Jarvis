import { Navigate, Route, Routes } from 'react-router-dom'
import LoginPage from './pages/login/loginpage'
import SignupPage from './pages/login/signuppage'
import WebUiApp from './pages/WebUiApp'
import { UseHydrated } from './store/usehydratestore'
import { useAuthStore } from './store/useauthstore'
import MobileScreenShareBridge from './components/MobileScreenShareBridge'
import { useEffect, useState } from 'react'
import splashVideo from './assets/splash-video.mp4'

export default function App() {
  const hydrated = UseHydrated()
  const isLoggedIn = useAuthStore((state) => state.isLoggedIn)
  const user = useAuthStore((state) => state.user)
  const [showSplash, setShowSplash] = useState(true)

  useEffect(() => {
    const accountId = isLoggedIn && user?.uid ? user.uid : ''
    void window.jarvis.userLoggedIn(accountId).catch((error: unknown) => {
      console.error('[Desktop] Could not activate the account:', error)
    })
  }, [isLoggedIn, user?.uid])

  useEffect(() => {
    const timeout = window.setTimeout(() => setShowSplash(false), 2_000)
    return () => window.clearTimeout(timeout)
  }, [])

  if (!hydrated || showSplash) {
    return (
      <div
        aria-label="Jarvice is starting"
        style={{
          alignItems: 'center',
          background: '#070b10',
          display: 'flex',
          height: '100vh',
          justifyContent: 'center',
          overflow: 'hidden',
          width: '100vw',
        }}
      >
        <video
          aria-hidden="true"
          autoPlay
          loop
          muted
          playsInline
          preload="auto"
          src={splashVideo}
          style={{ height: '100%', objectFit: 'cover', width: '100%' }}
        />
      </div>
    )
  }

  return (
    <>
      {isLoggedIn && user?.uid && <MobileScreenShareBridge uid={user.uid} embedded />}
      <Routes>
      <Route
        path="/login"
        element={isLoggedIn ? <Navigate to="/dashboard" replace /> : <LoginPage />}
      />
      <Route
        path="/signup"
        element={isLoggedIn ? <Navigate to="/dashboard" replace /> : <SignupPage />}
      />
      <Route
        path="/dashboard"
        element={isLoggedIn ? <WebUiApp /> : <Navigate to="/login" replace />}
      />
      <Route
        path="*"
        element={<Navigate to={isLoggedIn ? '/dashboard' : '/login'} replace />}
      />
      </Routes>
    </>
  )
}
