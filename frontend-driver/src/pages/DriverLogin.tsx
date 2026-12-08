import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { loginUser } from "../db/supabase";
import { useAuthStore } from "../store/useStore";

const PIN_STORAGE_KEY = "driver_pin_hash";
const CRED_STORAGE_KEY = "driver_creds";

// Simple SHA-256 hash for PIN (using Web Crypto API)
async function hashPin(pin: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(pin);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
}

function isPinStored(): boolean {
  return !!localStorage.getItem(PIN_STORAGE_KEY);
}

function obfuscate(text: string): string {
  return btoa(text.split("").reverse().join(""));
}

function deobfuscate(encoded: string): string {
  return atob(encoded).split("").reverse().join("");
}

export default function DriverLogin() {
  const [mode, setMode] = useState<"pin" | "email" | "setup">("email");
  const [pin, setPin] = useState("");
  const [setupPin, setSetupPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [setupStep, setSetupStep] = useState<"enter" | "confirm">("enter");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const navigate = useNavigate();
  const { setSession } = useAuthStore();

  // On mount, check if a PIN is stored
  useEffect(() => {
    if (isPinStored()) {
      setMode("pin");
    }
  }, []);

  // --- PIN Login ---
  async function handlePinLogin() {
    if (!pin) return;
    setIsLoading(true);
    setError("");

    try {
      const storedHash = localStorage.getItem(PIN_STORAGE_KEY);
      const storedCreds = localStorage.getItem(CRED_STORAGE_KEY);

      if (!storedHash || !storedCreds) {
        localStorage.removeItem(PIN_STORAGE_KEY);
        localStorage.removeItem(CRED_STORAGE_KEY);
        setMode("email");
        setPin("");
        setError("Session expired. Please login with email.");
        setIsLoading(false);
        return;
      }

      const enteredHash = await hashPin(pin);
      if (enteredHash !== storedHash) {
        setError("Invalid PIN. Try again.");
        setPin("");
        setIsLoading(false);
        return;
      }

      // PIN correct — decode stored credentials and login
      const decoded = deobfuscate(storedCreds);
      const [savedEmail, savedPassword] = decoded.split("|");

      const result = await loginUser(savedEmail, savedPassword);
      setSession(result.session);
      navigate("/driver/dashboard");
    } catch (err: any) {
      setError("Session expired. Please login with email.");
      setPin("");
      localStorage.removeItem(PIN_STORAGE_KEY);
      localStorage.removeItem(CRED_STORAGE_KEY);
      setMode("email");
    } finally {
      setIsLoading(false);
    }
  }

  // --- Email Login ---
  async function handleEmailLogin(e: React.FormEvent) {
    e.preventDefault();
    if (!email || !password) return;

    setIsLoading(true);
    setError("");

    try {
      const result = await loginUser(email, password);
      setSession(result.session);

      // Store obfuscated credentials for PIN re-login
      localStorage.setItem(CRED_STORAGE_KEY, obfuscate(`${email}|${password}`));

      // If PIN not yet set, prompt to set one
      if (!isPinStored()) {
        setMode("setup");
        setSetupPin("");
        setConfirmPin("");
        setSetupStep("enter");
      } else {
        navigate("/driver/dashboard");
      }
    } catch (err: any) {
      setError("Invalid email or password. Please try again.");
      console.error("Email login error:", err?.message);
    } finally {
      setIsLoading(false);
    }
  }

  // --- PIN Setup ---
  function handlePinKeyPress(key: string, target: "pin" | "setup" | "confirm") {
    if (key === "⌫") {
      if (target === "pin") setPin((p) => p.slice(0, -1));
      if (target === "setup") setSetupPin((p) => p.slice(0, -1));
      if (target === "confirm") setConfirmPin((p) => p.slice(0, -1));
    } else {
      if (target === "pin" && pin.length < 6) setPin((p) => p + key);
      if (target === "setup" && setupPin.length < 6) setSetupPin((p) => p + key);
      if (target === "confirm" && confirmPin.length < 6) setConfirmPin((p) => p + key);
    }
  }

  async function handleSetupPin() {
    if (setupStep === "enter") {
      if (setupPin.length < 4) {
        setError("PIN must be at least 4 digits.");
        return;
      }
      setSetupStep("confirm");
      setError("");
      return;
    }

    // Confirm step
    if (setupPin !== confirmPin) {
      setError("PINs do not match. Try again.");
      setConfirmPin("");
      setSetupStep("enter");
      setSetupPin("");
      setError("");
      return;
    }

    setIsLoading(true);
    try {
      const hashed = await hashPin(setupPin);
      localStorage.setItem(PIN_STORAGE_KEY, hashed);
      navigate("/driver/dashboard");
    } finally {
      setIsLoading(false);
    }
  }

  function handleSkipPin() {
    navigate("/driver/dashboard");
  }

  function handleLogoutAndReset() {
    localStorage.removeItem(PIN_STORAGE_KEY);
    localStorage.removeItem(CRED_STORAGE_KEY);
    setMode("email");
    setPin("");
    setError("");
  }

  const handleKeyClick = (key: string | number, target: "pin" | "setup" | "confirm") => {
    handlePinKeyPress(String(key), target);
  };

  // --- Render Numpad ---
  function renderNumpad(target: "pin" | "setup" | "confirm") {
    return (
      <div className="grid grid-cols-3 gap-3 mb-6">
        {[1, 2, 3, 4, 5, 6, 7, 8, 9, "", 0, "⌫"].map((key, i) => (
          <button
            key={i}
            type="button"
            disabled={isLoading}
            onClick={() => handleKeyClick(key, target)}
            className="h-14 text-2xl font-semibold rounded-lg border-2 border-gray-200 
                       hover:border-gray-400 active:scale-95 transition-all disabled:opacity-50
                       bg-white hover:bg-gray-50 disabled:cursor-not-allowed"
          >
            {key}
          </button>
        ))}
      </div>
    );
  }

  // --- PIN dots display ---
  function renderPinDots(length: number) {
    return (
      <div className="text-center text-3xl tracking-widest mb-6 h-10 font-bold text-gray-900">
        {"●".repeat(Math.min(length, 6))}
      </div>
    );
  }

  // --- PIN Login View ---
  if (mode === "pin") {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-b from-gray-900 to-gray-800 px-4">
        <div className="bg-white rounded-2xl p-8 shadow-2xl w-full max-w-sm">
          <h1 className="text-3xl font-bold text-center mb-2 text-gray-900">
            Driver Login
          </h1>
          <p className="text-gray-500 text-center text-sm mb-8">Enter your PIN</p>

          {renderPinDots(pin.length)}
          {renderNumpad("pin")}

          {error && (
            <p className="text-red-500 text-sm text-center mb-4 bg-red-50 p-3 rounded-lg">
              {error}
            </p>
          )}

          <button
            type="button"
            onClick={handlePinLogin}
            disabled={pin.length < 4 || isLoading}
            className="w-full h-12 bg-black text-white rounded-lg font-semibold 
                     hover:bg-gray-800 active:scale-95 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isLoading ? "Logging in..." : "Enter"}
          </button>

          <p className="text-xs text-gray-500 text-center mt-3">
            <button onClick={handleLogoutAndReset} className="underline hover:text-gray-700">
              Login with email instead
            </button>
          </p>
        </div>
      </div>
    );
  }

  // --- PIN Setup View ---
  if (mode === "setup") {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-b from-gray-900 to-gray-800 px-4">
        <div className="bg-white rounded-2xl p-8 shadow-2xl w-full max-w-sm">
          <h1 className="text-3xl font-bold text-center mb-2 text-gray-900">
            Set Up Quick PIN
          </h1>
          <p className="text-gray-500 text-center text-sm mb-8">
            {setupStep === "enter"
              ? "Create a PIN for quick login next time"
              : "Re-enter your PIN to confirm"}
          </p>

          {setupStep === "enter" ? (
            <>
              {renderPinDots(setupPin.length)}
              {renderNumpad("setup")}
            </>
          ) : (
            <>
              {renderPinDots(confirmPin.length)}
              {renderNumpad("confirm")}
            </>
          )}

          {error && (
            <p className="text-red-500 text-sm text-center mb-4 bg-red-50 p-3 rounded-lg">
              {error}
            </p>
          )}

          <button
            type="button"
            onClick={handleSetupPin}
            disabled={
              (setupStep === "enter" && setupPin.length < 4) ||
              (setupStep === "confirm" && confirmPin.length < 4) ||
              isLoading
            }
            className="w-full h-12 bg-black text-white rounded-lg font-semibold 
                     hover:bg-gray-800 active:scale-95 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isLoading ? "Saving..." : setupStep === "enter" ? "Continue" : "Confirm PIN"}
          </button>

          <p className="text-xs text-gray-500 text-center mt-3">
            <button onClick={handleSkipPin} className="underline hover:text-gray-700">
              Skip — don't set a PIN
            </button>
          </p>
        </div>
      </div>
    );
  }

  // --- Email/Password Login View ---
  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-b from-gray-900 to-gray-800 px-4">
      <div className="bg-white rounded-2xl p-8 shadow-2xl w-full max-w-md">
        <h1 className="text-3xl font-bold text-center mb-2 text-gray-900">
          DistroFlow Driver
        </h1>
        <p className="text-gray-500 text-center text-sm mb-8">
          Field Route &amp; Delivery Portal
        </p>

        <form onSubmit={handleEmailLogin} className="space-y-4">
          <div>
            <label className="block text-sm font-semibold text-gray-700 mb-1">
              Email
            </label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="E mail"
              className="w-full h-11 px-3 border border-gray-300 rounded-lg focus:outline-none focus:border-gray-500"
            />
          </div>

          <div>
            <label className="block text-sm font-semibold text-gray-700 mb-1">
              Password
            </label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full h-11 px-3 border border-gray-300 rounded-lg focus:outline-none focus:border-gray-500"
            />
          </div>

          {error && (
            <p className="text-red-500 text-sm text-center bg-red-50 p-3 rounded-lg">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={isLoading}
            className="w-full h-11 bg-black text-white rounded-lg font-semibold hover:bg-gray-800 disabled:opacity-50 disabled:cursor-not-allowed mt-6"
          >
            {isLoading ? "Logging in..." : "Login"}
          </button>
        </form>
      </div>
    </div>
  );
}