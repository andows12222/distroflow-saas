import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "../db/supabase";
import { useAuthStore } from "../store/useStore";

export default function DriverAddLead() {
  const navigate = useNavigate();
  const { session } = useAuthStore();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");
  const [ownerName, setOwnerName] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");

  async function handleSubmit() {
    if (!name.trim()) {
      setMessage("Shop name is required.");
      return;
    }

    setSaving(true);
    setMessage("");
    try {
      const { error } = await supabase.from("shop_leads").insert({
        name: name.trim(),
        phone: phone.trim() || null,
        address: address.trim() || null,
        owner_name: ownerName.trim() || null,
        notes: notes.trim() || null,
        driver_id: session?.user?.id || null,
        status: "pending",
      });
      if (error) throw error;
      setMessage("✅ Lead submitted! Admin will review and add the shop.");
      setName("");
      setPhone("");
      setAddress("");
      setOwnerName("");
      setNotes("");
    } catch (err: any) {
      setMessage("Error: " + err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="bg-white border-b px-4 py-4 sticky top-0 z-10 shadow-sm">
        <button
          onClick={() => navigate(-1)}
          className="text-gray-600 text-sm mb-2 hover:text-gray-900"
        >
          ← Back
        </button>
        <h1 className="text-xl font-bold text-gray-900">Add New Shop Lead</h1>
        <p className="text-xs text-gray-500 mt-1">Found a potential customer? Submit them here for admin approval.</p>
      </div>

      <div className="px-4 py-4 space-y-4 max-w-lg mx-auto">
        {message && (
          <div className={`p-3 rounded-lg text-sm font-medium ${
            message.startsWith("Error") || message.startsWith("❌")
              ? "bg-red-50 text-red-700"
              : "bg-green-50 text-green-700"
          }`}>
            {message}
          </div>
        )}

        <div className="bg-white rounded-xl border p-5 space-y-4">
          <div>
            <label className="text-xs text-gray-500 block mb-1">Shop Name *</label>
            <input
              type="text"
              placeholder="e.g. Perera Grocery"
              className="w-full h-12 px-3 border rounded-xl text-base"
              value={name}
              onChange={e => setName(e.target.value)}
            />
          </div>

          <div>
            <label className="text-xs text-gray-500 block mb-1">Owner Name</label>
            <input
              type="text"
              placeholder="e.g. Mrs. Perera"
              className="w-full h-12 px-3 border rounded-xl text-base"
              value={ownerName}
              onChange={e => setOwnerName(e.target.value)}
            />
          </div>

          <div>
            <label className="text-xs text-gray-500 block mb-1">Phone</label>
            <input
              type="tel"
              placeholder="e.g. 0771234567"
              className="w-full h-12 px-3 border rounded-xl text-base"
              value={phone}
              onChange={e => setPhone(e.target.value)}
            />
          </div>

          <div>
            <label className="text-xs text-gray-500 block mb-1">Address</label>
            <textarea
              rows={2}
              placeholder="e.g. No. 123, Galle Road, Colombo"
              className="w-full px-3 py-3 border rounded-xl text-base resize-none"
              value={address}
              onChange={e => setAddress(e.target.value)}
            />
          </div>

          <div>
            <label className="text-xs text-gray-500 block mb-1">Notes</label>
            <textarea
              rows={2}
              placeholder="Optional notes about this shop"
              className="w-full px-3 py-3 border rounded-xl text-base resize-none"
              value={notes}
              onChange={e => setNotes(e.target.value)}
            />
          </div>
        </div>

        <button
          onClick={handleSubmit}
          disabled={saving || !name.trim()}
          className="w-full h-14 rounded-2xl bg-slate-900 text-white font-bold text-base hover:bg-slate-800 disabled:opacity-50"
        >
          {saving ? "Submitting..." : "Submit Lead for Approval"}
        </button>
      </div>
    </div>
  );
}