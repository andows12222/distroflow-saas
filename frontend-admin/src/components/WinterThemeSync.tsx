import { useEffect } from "react";
import { supabase } from "../db/supabase";
import { useAuthStore } from "../store/useStore";

export default function WinterThemeSync() {
  const orgId = useAuthStore((s) => s.organization?.id);

  useEffect(() => {
    if (!orgId) {
      document.documentElement.classList.remove("winter-theme");
      return;
    }

    let active = true;
    const load = async () => {
      const { data } = await supabase
        .from("app_settings")
        .select("value")
        .eq("organization_id", orgId)
        .eq("key", "winter_theme_enabled")
        .maybeSingle();
      if (active) {
        document.documentElement.classList.toggle("winter-theme", data?.value === true);
      }
    };
    void load();

    const channel = supabase
      .channel(`winter-theme-${orgId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "app_settings",
          filter: `organization_id=eq.${orgId}`,
        },
        (payload) => {
          const row = payload.new as { key?: string; value?: unknown };
          if (row?.key === "winter_theme_enabled" && typeof row?.value === "boolean") {
            document.documentElement.classList.toggle("winter-theme", row.value);
          }
        }
      )
      .subscribe();

    return () => {
      active = false;
      void supabase.removeChannel(channel);
    };
  }, [orgId]);

  return null;
}
