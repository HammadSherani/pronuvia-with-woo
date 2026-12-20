import { SignupShell }           from "@/components/website/signup-shell";
import { PhysicianRegisterForm } from "@/components/website/physician-register-form";

export const metadata = { title: "Join Our Partnering Practitioner Program – Pronuvia" };

export default function PartneringPhysicianPage() {
  return (
    <SignupShell
      eyebrow="Practitioner Program"
      title="Join Our Partnering Practitioner Program"
      lead="Complete the registration form below. Our team will review your application and notify you once your account is approved."
    >
      <PhysicianRegisterForm />
    </SignupShell>
  );
}
