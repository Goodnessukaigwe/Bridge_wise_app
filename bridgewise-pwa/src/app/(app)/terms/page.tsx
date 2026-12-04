import type { Metadata } from "next";
import { LegalPage } from "@/components/legal/LegalPage";

export const metadata: Metadata = { title: "Terms · OnRecord" };

export default function TermsPage() {
  return (
    <LegalPage title="Terms of use" updated="28 November 2026">
      <p>OnRecord helps you keep track of your orders, stock and money. By creating an account you agree to the following.</p>
      <h2>Your account</h2>
      <ul>
        <li>Keep your password to yourself. You are responsible for what is done with your account.</li>
        <li>Use a real email address you can open, so we can send you codes.</li>
      </ul>
      <h2>Your records</h2>
      <ul>
        <li>Your records are yours. You can delete your account and its records at any time.</li>
        <li>OnRecord works out totals for you, but please check important figures. We are not responsible for losses from wrong records.</li>
        <li>Only add customer details you are allowed to keep, and look after them.</li>
      </ul>
      <h2>The service</h2>
      <ul>
        <li>We work hard to keep OnRecord running and your copy safe, but we cannot promise it will never be unavailable.</li>
        <li>We may update these terms. We will tell you in the app if anything important changes.</li>
      </ul>
    </LegalPage>
  );
}
