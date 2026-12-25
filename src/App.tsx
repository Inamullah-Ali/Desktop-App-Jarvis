import { Navigate, Route, Routes } from 'react-router-dom'
import LoginPage from './pages/login/loginpage'
import SignupPage from './pages/login/signuppage'
import WebUiApp from './renderer/src/App'
import { UseHydrated } from './store/usehydratestore'
import { useAuthStore } from './store/useauthstore'
import MobileScreenShareBridge from './components/MobileScreenShareBridge'
import { useEffect } from 'react'

export default function App() {
  const hydrated = UseHydrated()
  const isLoggedIn = useAuthStore((state) => state.isLoggedIn)
  const user = useAuthStore((state) => state.user)

  useEffect(() => {
    const accountId = isLoggedIn && user?.uid ? user.uid : ''
    void window.jarvis.userLoggedIn(accountId).catch((error: unknown) => {
      console.error('[Desktop] Could not activate the account:', error)
    })
  }, [isLoggedIn, user?.uid])

  if (!hydrated) return <div className="app-loading">Loading Jarvice...</div>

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
