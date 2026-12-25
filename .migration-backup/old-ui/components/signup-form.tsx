import { cn } from "cn"

import { Button } from "@/components/ui/button"
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldSeparator,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { useState } from "react"
import { useForm } from "react-hook-form"
import { Link, useNavigate } from "react-router-dom"
import type { User } from "@/types/user"
import { useAuthStore } from "@/store/useauthstore"
import { LoaderCircle } from "lucide-react"

export function SignupForm({
  className,
  ...props
}: React.ComponentProps<"form">) {
  const {
    register,
    handleSubmit,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<User>()
  const signup = useAuthStore((s) => s.signup)
  const loginWithGoogle = useAuthStore((s) => s.loginWithGoogle)
  const navigate = useNavigate()
  const password = watch("password")
  const [isGoogleSubmitting, setIsGoogleSubmitting] = useState(false)

  const onGoogleSignup = async () => {
    try {
      setIsGoogleSubmitting(true)
      await loginWithGoogle()
      navigate("/dashboard")
    } catch (error: unknown) {
      alert(error instanceof Error ? error.message : "Unable to sign up with Google")
    } finally {
      setIsGoogleSubmitting(false)
    }
  }

  const onSubmit = async (data: User) => {
    try {
      await signup(data.name, data.email, data.phone, data.password)
      navigate("/dashboard")
    } catch (error: unknown) {
      alert(error instanceof Error ? error.message : "Unable to create account")
    }
  }

  return (
    <form
      {...props}
      onSubmit={handleSubmit(onSubmit)}
      className={cn("flex flex-col gap-6", className)}
    >
      <FieldGroup>
        <div className="flex flex-col items-center gap-1 text-center">
          <h1 className="text-2xl font-bold">Create your account</h1>
          <p className="text-sm text-balance text-muted-foreground">
            Fill in the form below to create your account
          </p>
        </div>
        <Field>
          <FieldLabel htmlFor="name">Full Name</FieldLabel>
          <Input
            id="name"
            {...register("name", { required: "Full name is required" })}
            type="text"
            placeholder="John Doe"
            className="bg-background rounded-md"
          />
          {errors.name && <FieldDescription className="text-destructive">{errors.name.message}</FieldDescription>}
        </Field>
        <Field>
          <FieldLabel htmlFor="email">Email</FieldLabel>
          <Input
            id="email"
            {...register("email", {
              required: "Email is required",
              pattern: {
                value: /^\S+@\S+\.\S+$/,
                message: "Enter a valid email address",
              },
            })}
            type="email"
            placeholder="m@example.com"
            className="bg-background rounded-md"
          />
          {errors.email && <FieldDescription className="text-destructive">{errors.email.message}</FieldDescription>}
        </Field>
        <Field>
          <FieldLabel htmlFor="phone">Phone</FieldLabel>
          <Input
            id="phone"
            {...register("phone", { required: "Phone number is required" })}
            type="tel"
            placeholder="Phone number"
            className="bg-background rounded-md"
          />
          {errors.phone && <FieldDescription className="text-destructive">{errors.phone.message}</FieldDescription>}
        </Field>
        <Field>
          <FieldLabel htmlFor="password">Password</FieldLabel>
          <Input
            id="password"
            {...register("password", {
              required: "Password is required",
              minLength: {
                value: 8,
                message: "Password must be at least 8 characters",
              },
            })}
            type="password"
            className="bg-background rounded-md"
          />
          {errors.password && <FieldDescription className="text-destructive">{errors.password.message}</FieldDescription>}
          <FieldDescription>
            Must be at least 8 characters long.
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="confirm-password">Confirm Password</FieldLabel>
          <Input
            id="confirm-password"
            {...register("confirmPassword", {
              required: "Please confirm your password",
              validate: (value) => value === password || "Passwords do not match",
            })}
            type="password"
            className="bg-background rounded-md"
          />
          {errors.confirmPassword && <FieldDescription className="text-destructive">{errors.confirmPassword.message}</FieldDescription>}
          <FieldDescription>Please confirm your password.</FieldDescription>
        </Field>
        <Field>
          <Button type="submit" disabled={isSubmitting}>
            {isSubmitting && <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />}
            {isSubmitting ? "Creating account..." : "Create Account"}
          </Button>
        </Field>
        <FieldSeparator>Or continue with</FieldSeparator>
        <Field>
          <Button
            variant="outline"
            type="button"
            onClick={onGoogleSignup}
            disabled={isGoogleSubmitting || isSubmitting}
            aria-busy={isGoogleSubmitting}
          >
            {isGoogleSubmitting && <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />}
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 48 48"
            >
              <path
                fill="#EA4335"
                d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
              />
              <path
                fill="#4285F4"
                d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.24 5.48-4.7 7.18l7.2 5.59c4.2-3.87 7.54-9.59 7.54-17.24z"
              />
              <path
                fill="#FBBC05"
                d="M10.54 28.59a14.4 14.4 0 0 1 0-9.18l-7.98-6.19a23.94 23.94 0 0 0 0 21.56l7.98-6.19z"
              />
              <path
                fill="#34A853"
                d="M24 48c6.47 0 11.93-2.13 15.91-5.79l-7.2-5.59c-2 1.35-4.57 2.15-8.71 2.15-6.26 0-11.57-4.22-13.46-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
              />
            </svg>
            {isGoogleSubmitting ? "Signing up with Google..." : "Sign up with Google"}
          </Button>
          <FieldDescription className="px-6 text-center">
            Already have an account? <Link to="/login">Sign in</Link>
          </FieldDescription>
        </Field>
      </FieldGroup>
    </form>
  )
}
