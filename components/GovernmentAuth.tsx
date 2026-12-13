import React from 'react';

interface GovernmentAuthProps {
  onAuthSuccess?: (data: never) => void;
}

// This prototype intentionally fails closed. The previous implementation generated
// OTPs in the browser, logged them to the console, and inferred privileged roles
// from email text. It must not be used as an authentication mechanism.
const GovernmentAuth: React.FC<GovernmentAuthProps> = () => {
  return (
    <main className="min-h-screen flex items-center justify-center bg-slate-950 p-6">
      <section className="max-w-xl rounded-xl border border-amber-500/40 bg-slate-900 p-8 text-white">
        <h1 className="text-2xl font-semibold">Government employee portal unavailable</h1>
        <p className="mt-4 text-slate-300">
          This prototype does not currently have a server-verified government identity,
          email-delivered one-time passcode, or trusted role-provisioning integration.
        </p>
        <p className="mt-3 text-slate-300">
          Sign-in is disabled until those controls are implemented and independently tested.
          Do not upload employee identity documents to this prototype.
        </p>
      </section>
    </main>
  );
};

export default GovernmentAuth;
