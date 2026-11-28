import { SignIn } from "@clerk/nextjs";
import { AuthPage } from "@/components/AuthPage";

// Clerk's sign-in: Google, Microsoft, GitHub, GitLab and email + password,
// whichever are switched on in the Clerk Dashboard (User & authentication).
export default function SignInPage() {
  return (
    <AuthPage>
      <SignIn />
    </AuthPage>
  );
}
