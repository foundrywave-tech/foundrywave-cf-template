import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";

export default function Contact() {
  const [contactForm, setContactForm] = useState({ name: "", email: "", message: "" });

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const id = crypto.randomUUID();
      const { error: dbError } = await supabase.from("contact_messages").insert({
        id,
        name: contactForm.name,
        email: contactForm.email,
        message: contactForm.message,
      });
      if (dbError) throw dbError;

      await supabase.functions.invoke("contact-notification", {
        body: {
          templateName: "contact-notification",
          recipientEmail: contactForm.email,
          idempotencyKey: `contact-notify-${id}`,
          templateData: {
            name: contactForm.name,
            email: contactForm.email,
            message: contactForm.message,
          },
        },
      });

      toast.success("sent");
    } catch (err) {
      toast.error("oops");
    }
  };

  return <form onSubmit={onSubmit}>{/* ... */}</form>;
}
