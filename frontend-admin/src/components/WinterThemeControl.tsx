import { useEffect, useState } from "react";
import { supabase } from "../db/supabase";
import { useAuthStore } from "../store/useStore";

export default function WinterThemeControl() {
  const orgId = useAuthStore((s) => s.organization?.id);
  const [enabled, setEnabled] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!orgId) return;
    supabase
      .from("app_settings")
      .select("value")
      .eq("organization_id", orgId)
      .eq("key", "winter_theme_enabled")
      .maybeSingle()
      .then(({ data }) => {
        if (data) setEnabled(data.value === true);
      });
  }, [orgId]);

  async function toggle() {
    if (!orgId) return;
    const next = !enabled;
    setSaving(true);
    setError("");
    const { error: saveError } = await supabase
      .from("app_settings")
      .upsert(
        {
          organization_id: orgId,
          key: "winter_theme_enabled",
          value: next,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "organization_id,key" }
      );
    if (saveError) setError(saveError.message);
    else {
      setEnabled(next);
      document.documentElement.classList.toggle("winter-theme", next);
    }
    setSaving(false);
  }

  return (
    <section className="rounded-2xl border border-sky-200 bg-sky-50 p-5 flex items-center justify-between gap-4">
      <div>
        <h2 className="font-semibold text-slate-900">❄ Winter Frost Theme</h2>
        <p className="text-sm text-slate-600 mt-1">
          Optional seasonal snowfall and frost styling for your team.
        </p>
        {error && (
          <p role="alert" className="text-sm text-rose-700 mt-1">
            {error}
          </p>
        )}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        disabled={saving || !orgId}
        onClick={toggle}
        className={
          "relative h-8 w-14 rounded-full transition-colors disabled:opacity-50 " +
          (enabled ? "bg-sky-600" : "bg-slate-300")
        }
      >
        <span
          className={
            "absolute top-1 h-6 w-6 rounded-full bg-white shadow transition-transform " +
            (enabled ? "translate-x-7" : "translate-x-1")
          }
        />
        <span className="sr-only">
          {enabled ? "Turn winter theme off" : "Turn winter theme on"}
        </span>
      </button>
    </section>
  );
}
