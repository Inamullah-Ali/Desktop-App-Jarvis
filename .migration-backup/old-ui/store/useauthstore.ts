import { nowMillis } from '../../lib/date'
import { auth, db } from '../../electron/core/firebase' // Apna path check karein
import {
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signInWithCredential,
  signOut,
} from 'firebase/auth'
import { doc, setDoc, getDoc } from 'firebase/firestore'
import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'

interface User {
  uid: string
  name: string
  email: string
  phone?: string
}

interface AuthState {
  isLoggedIn: boolean
  user: User | null
  login: (email: string, password: string) => Promise<void>
  loginWithGoogle: () => Promise<void>
  signup: (name: string, email: string, phone: string, password: string) => Promise<void>
  logout: () => Promise<void>
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      isLoggedIn: false,
      user: null,

      login: async (email, password) => {
        try {
          const result = await signInWithEmailAndPassword(auth, email, password)
          const userDoc = await getDoc(doc(db, 'users', result.user.uid))
          const userData = userDoc.exists() ? (userDoc.data() as User) : null
          await window.jarvis.userLoggedIn(result.user.uid)
          
          set({ 
            isLoggedIn: true, 
            user: userData ? { ...userData, uid: result.user.uid } : null 
          })
        } catch (error) {
          set({ isLoggedIn: false, user: null })
          throw error
        }
      },

      loginWithGoogle: async () => {
        try {
          const clientId = import.meta.env.VITE_GOOGLE_DESKTOP_CLIENT_ID
          if (!clientId) {
            throw new Error('Set VITE_GOOGLE_DESKTOP_CLIENT_ID in the project .env file.')
          }

          const tokens = await window.jarvis.googleLoginWithSystemBrowser(clientId)
          const credential = GoogleAuthProvider.credential(null, tokens.accessToken)
          const result = await signInWithCredential(auth, credential)
          const firebaseUser = result.user
          const userRef = doc(db, 'users', firebaseUser.uid)
          const userDoc = await getDoc(userRef)
          const existingUser = userDoc.exists() ? (userDoc.data() as User) : null
          const phone = existingUser?.phone || firebaseUser.phoneNumber
          const userData: User = {
            uid: firebaseUser.uid,
            name: existingUser?.name || firebaseUser.displayName || 'Google User',
            email: firebaseUser.email || existingUser?.email || '',
            ...(phone ? { phone } : {}),
          }

          if (!userDoc.exists()) {
            await setDoc(userRef, { ...userData, createdAt: nowMillis() })
          }

          await window.jarvis.userLoggedIn(firebaseUser.uid)
          set({ isLoggedIn: true, user: userData })
        } catch (error) {
          set({ isLoggedIn: false, user: null })
          throw error
        }
      },

      signup: async (name, email, phone, password) => {
        try {
          const result = await createUserWithEmailAndPassword(auth, email, password)
          const newUser = {
            uid: result.user.uid,
            name,
            email,
            phone,
            createdAt: nowMillis()
          }
          
          // Firestore mein save karein
          await setDoc(doc(db, 'users', result.user.uid), newUser)
          await window.jarvis.userLoggedIn(result.user.uid)
          set({ isLoggedIn: true, user: newUser })
        } catch (error) {
          set({ isLoggedIn: false, user: null })
          throw error
        }
      },

      logout: async () => {
        await window.jarvis.chatStopVoice()
        const currentUserId = auth.currentUser?.uid
        await window.jarvis.userLoggedIn('')
        try {
          await signOut(auth)
          set({ isLoggedIn: false, user: null })
        } catch (error) {
          if (currentUserId && auth.currentUser?.uid === currentUserId) {
            await window.jarvis.userLoggedIn(currentUserId)
          }
          throw error
        }
      },
    }),
    {
      name: 'auth-storage',
      storage: createJSONStorage(() => localStorage),
    },
  ),
)