import type { Metadata } from "next";
import { LegalPage } from "@/components/legal/LegalPage";

export const metadata: Metadata = { title: "Privacy notice · OnRecord" };

export default function PrivacyPage() {
  return (
    <LegalPage title="Privacy notice" updated="28 November 2026">
      <h2>What we keep</h2>
      <ul>
        <li>Your account: your email address, a scrambled form of your password (we can never see the password itself), and your business name.</li>
        <li>Your business records: orders (including the chat text you paste in), customers and their phone numbers and addresses, products and stock, sales and expenses, and your business details and logo.</li>
      </ul>
      <h2>Where it is kept</h2>
      <p>
        Everything is saved on your phone first. When you have network, a copy is kept in our online database (Supabase) so
        you can get it back on another phone. Sign-in codes are sent from our Gmail account.
      </p>
      <p>
        When you use the assistant or paste a chat to be read automatically, that text is sent to Google’s Gemini service to
        be understood. It is not kept by OnRecord after the answer comes back.
      </p>
      <h2>Who can see it</h2>
      <p>Only you, when signed in. We do not sell your data or show you adverts.</p>
      <h2>Deleting it</h2>
      <p>
        Open the account button at the top of the app and tap <strong>Delete my account</strong>. That removes your account
        and every record kept online for it straight away. Signing out also lets you remove the records from that phone.
      </p>
      <h2>Questions</h2>
      <p>Email us at the address the sign-in codes come from.</p>
    </LegalPage>
  );
}
