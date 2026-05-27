import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";

export default function Volunteer() {
  const [volunteerForm, setVolunteerForm] = useState({ name: "", email: "", phone: "", interests: [] as string[] });

  const onSubmit = async () => {
    const id = crypto.randomUUID();
    const { error } = await supabase.from("volunteer_signups").insert({
      id,
      name: volunteerForm.name,
      email: volunteerForm.email,
      phone: volunteerForm.phone || null,
      interests: volunteerForm.interests,
    });
    if (error) throw error;

    await supabase.functions.invoke("volunteer-notification", {
      body: {
        templateName: "volunteer-notification",
        recipientEmail: volunteerForm.email,
        idempotencyKey: `vol-${id}`,
        templateData: {
          name: volunteerForm.name,
          email: volunteerForm.email,
          phone: volunteerForm.phone || "Not provided",
          interests: volunteerForm.interests,
        },
      },
    });
  };

  return <button onClick={onSubmit}>Sign up</button>;
}
