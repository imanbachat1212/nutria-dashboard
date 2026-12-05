import { createFileRoute } from "@tanstack/react-router";

const BUSINESS_NAME = "Sura Hawli";
const CONTACT_EMAIL = "sura.hawli@gmail.com";
const LAST_UPDATED = "3 December 2026";

export const Route = createFileRoute("/privacy")({
  head: () => ({
    meta: [
      { title: "Privacy Policy — Sura Hawli" },
      {
        name: "description",
        content: "How Sura Hawli's nutrition coaching service collects, uses and protects your data.",
      },
    ],
  }),
  component: PrivacyPage,
});

// Public page: __root.tsx renders this outside the authenticated shell (like /login), so Meta's
// app review, clients and anyone else can open it without an account.
function PrivacyPage() {
  return (
    <main className="min-h-screen bg-background px-4 py-10 text-foreground">
      <article className="mx-auto max-w-2xl space-y-6 text-[15px] leading-relaxed">
        <header className="space-y-2">
          <h1 className="text-3xl font-semibold tracking-tight">Privacy Policy</h1>
          <p className="text-sm text-muted-foreground">Last updated: {LAST_UPDATED}</p>
        </header>

        <p>
          This policy explains how {BUSINESS_NAME} (“we”, “us”), a dietitian and nutrition coaching
          practice based in Lebanon, collects, uses and protects your personal information when you
          use our coaching service, including our WhatsApp assistant and client dashboard.
        </p>

        <Section title="1. Information we collect">
          <ul className="list-disc space-y-1 pl-5">
            <li>Contact details: your name and WhatsApp phone number.</li>
            <li>
              Health and lifestyle information you or your dietitian provide: for example age,
              height, weight, goals, allergies, dietary preferences, medical conditions relevant to
              your nutrition plan, and exercise.
            </li>
            <li>
              Messages and photos you send on WhatsApp, such as meal descriptions and pictures of
              your food.
            </li>
            <li>Meal logs, meal plans, notes and appointment details created as part of your care.</li>
          </ul>
        </Section>

        <Section title="2. How we use it">
          <ul className="list-disc space-y-1 pl-5">
            <li>To provide nutrition coaching, build and adjust your meal plan, and track progress.</li>
            <li>
              To estimate the calories and nutrients in the meals you log and to reply to your
              WhatsApp messages. Your dietitian reviews entries before they are approved.
            </li>
            <li>To book appointments and contact you about your care.</li>
            <li>To keep the service secure and to fix problems.</li>
          </ul>
          <p>We do not sell your personal information and we do not use it for third-party advertising.</p>
        </Section>

        <Section title="3. Automated (AI) processing">
          <p>
            Messages and meal photos you send may be processed by artificial-intelligence services
            to identify foods and estimate nutrition values. These estimates can be wrong. They are
            not medical advice and are reviewed by your dietitian. Please talk to your dietitian or
            a doctor before making health decisions.
          </p>
        </Section>

        <Section title="4. Who we share it with">
          <p>
            Only the people and service providers needed to run the service: your dietitian and
            authorised practice staff; Meta (WhatsApp), which carries your messages; and technology
            providers that host our systems, store data and run the AI processing described above.
            These providers may only use your data to provide their service to us. We may disclose
            information if required by law.
          </p>
        </Section>

        <Section title="5. How long we keep it">
          <p>
            We keep your information while you are a client and for as long afterwards as needed for
            your care records, legal obligations or to resolve disputes. You can ask us to delete
            it sooner (see section 7).
          </p>
        </Section>

        <Section title="6. Security">
          <p>
            We use access controls, role-based permissions and other reasonable safeguards to
            protect your information. No online service is completely secure, so we cannot
            guarantee absolute security.
          </p>
        </Section>

        <Section title="7. Your choices and data deletion">
          <p>You can ask us at any time to:</p>
          <ul className="list-disc space-y-1 pl-5">
            <li>give you a copy of the information we hold about you,</li>
            <li>correct information that is wrong, or</li>
            <li>delete your information and stop contacting you on WhatsApp.</li>
          </ul>
          <p>
            To make a request, including a data deletion request, email{" "}
            <a className="underline" href={`mailto:${CONTACT_EMAIL}?subject=Data%20request`}>
              {CONTACT_EMAIL}
            </a>{" "}
            from the address you use with us or message us on WhatsApp. We will confirm your identity
            and respond within a reasonable time. You can also stop messaging the WhatsApp number at any
            time.
          </p>
        </Section>

        <Section title="8. Children">
          <p>
            Our service is for adults. If a client is under 18, we ask that a parent or guardian
            gives consent and is involved in their care.
          </p>
        </Section>

        <Section title="9. Changes to this policy">
          <p>
            We may update this policy from time to time. The “Last updated” date above shows the
            latest version.
          </p>
        </Section>

        <Section title="10. Contact">
          <p>
            {BUSINESS_NAME} —{" "}
            <a className="underline" href={`mailto:${CONTACT_EMAIL}`}>
              {CONTACT_EMAIL}
            </a>
          </p>
        </Section>
      </article>
    </main>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h2 className="text-lg font-semibold">{title}</h2>
      {children}
    </section>
  );
}
