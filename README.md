# Flour Distribution Business Management System

A complete offline-first, full-stack business management system for flour distribution operations. Built with free and open-source tools only.

## 📋 Overview

This system consists of:
- **Driver Portal**: PWA for tablet/mobile use, works offline with automatic sync
- **Admin Portal**: Web dashboard for management, analytics, and reporting
- **Supabase Backend**: PostgreSQL database with real-time sync capabilities
- **Offline-First Architecture**: Uses Dexie.js (IndexedDB) for local caching

## 🛠️ Tech Stack

| Component | Technology | Why |
|-----------|-----------|-----|
| Frontend | React 18 + Vite | Fast, modern, PWA-ready |
| Styling | Tailwind CSS | Responsive, utility-first CSS |
| Local DB | Dexie.js (IndexedDB) | Best offline-first JS database |
| Cloud DB | Supabase (PostgreSQL) | Free, scalable, real-time |
| Auth | Supabase Auth + JWT | Secure, role-based |
| State | Zustand | Lightweight global state |
| Forms | React Hook Form + Zod | Validated form handling |
| Charts | Recharts | Free React charts |
| PDF | jsPDF + autotable | PDF generation |
| Routing | React Router | Client-side navigation |
| PWA | Vite PWA Plugin | Service worker, offline support |

## 🚀 Quick Start (5 minutes)

### Prerequisites
- Node.js 18+ (https://nodejs.org)
- Git (https://git-scm.com)
- Supabase free account (https://supabase.com)

### Step 1: Setup Supabase

1. Go to https://supabase.com and create a free account
2. Create a new project named "flour-mgmt"
3. Go to SQL Editor and run all commands from `supabase-schema.sql`
4. Go to Authentication → Users → Create User:
   - **Admin**: email: `admin@flourmgmt.local`, password: `9999`
   - **Driver**: email: `driver@flourmgmt.local`, password: `1234`
5. Copy the admin UUID (click the user) and run:
   ```sql
   INSERT INTO profiles (id, role, name) VALUES ('<admin-uuid>', 'admin', 'Admin');
   ```
6. Do the same for driver user

### Step 2: Get Supabase Credentials

1. Go to Supabase Dashboard → Settings → API
2. Copy:
   - Project URL → `VITE_SUPABASE_URL`
   - anon public key → `VITE_SUPABASE_ANON_KEY`

### Step 3: Configure Environment

Create `.env.local` in both frontends. Replace the placeholder values with your real Supabase credentials:

**frontend-driver/.env.local:**
```env
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your-anon-key
```

**frontend-admin/.env.local:**
```env
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your-anon-key
```

### Step 4: Install & Run

```bash
# Install all dependencies
npm run install-all

# Terminal 1: Driver Portal (port 5174)
npm run dev:driver

# Terminal 2: Admin Portal (port 5173)
npm run dev:admin
```

**Driver Portal**: http://localhost:5174 (PIN: `1234`)
**Admin Portal**: http://localhost:5173 (Email: `admin@flourmgmt.local`, Password: `9999`)

## 📁 Project Structure

```
flour-distribution-system/
├── frontend-driver/          # Driver mobile/tablet PWA
│   ├── src/
│   │   ├── pages/           # Login, Dashboard, SaleEntry, Expense, Summary
│   │   ├── db/              # Supabase client, Dexie.js schemas
│   │   ├── sync/            # Offline sync engine
│   │   ├── hooks/           # useOnlineStatus, useSync
│   │   ├── logic/           # Business calculations
│   │   ├── store/           # Zustand state management
│   │   └── App.tsx          # Routing & auth
│   └── public/              # PWA manifest, icons
│
├── frontend-admin/          # Admin dashboard
│   ├── src/
│   │   ├── pages/           # Login, Dashboard, Products, Outstanding, Reports
│   │   ├── components/      # Navigation
│   │   ├── db/              # Supabase client
│   │   ├── store/           # Zustand state management
│   │   └── App.tsx          # Routing & auth
│
└── supabase-schema.sql      # Complete database schema
```

## 🎯 Core Features

### Driver Portal
- ✅ **Login with PIN**: Simple 4-digit PIN for drivers
- ✅ **Daily Route**: View list of shops for the day
- ✅ **Sale Entry**: Record quantity, price, returns per product
- ✅ **Payment Tracking**: Record cash collected per shop
- ✅ **Expense Logging**: Fuel, maintenance, food, other costs
- ✅ **Day Summary**: Final totals, net deposit, per-product breakdown
- ✅ **Offline-First**: All data stored locally, syncs when online
- ✅ **PWA Support**: Install as app on mobile/tablet

### Admin Portal
- ✅ **Dashboard**: Real-time stats (sales, collections, outstanding, losses)
- ✅ **Product Management**: Update prices, activate/deactivate products
- ✅ **Outstanding Balances**: View unpaid amounts by shop
- ✅ **Reports**: Daily/weekly/monthly PDF export
- ✅ **Role-Based Access**: Admins see all data, drivers see only their sessions

## 💾 Offline-First Data Flow

```
Driver Action (online or offline)
    ↓
Write to Dexie.js (local IndexedDB) - INSTANT
    ↓
Add to syncQueue table
    ↓
When Online → Sync Engine → Push to Supabase
    ↓
Mark as synced locally
    ↓
Admin sees data in real-time (if online)
```

### Key Files
- `frontend-driver/src/sync/syncEngine.ts` - Handles offline queue management
- `frontend-driver/src/hooks/useSync.ts` - Auto-sync every 2 minutes
- `frontend-driver/src/db/localDb.ts` - Dexie.js schema definitions

## 🔐 Authentication & Security

- **Supabase Auth**: Industry-standard JWT tokens
- **Row-Level Security**: Drivers see only their data
- **PIN for Drivers**: Simple 4-digit codes (change after setup)
- **Email/Password for Admins**: Strong credentials recommended

### Create Admin Users
```sql
-- Go to Supabase → Authentication → Users → Create User
-- Email: manager@yourshop.local
-- Password: StrongPassword123
-- Then run:
INSERT INTO profiles (id, role, name) VALUES ('<uuid>', 'admin', 'Manager Name');
```

### Create Driver Users
```sql
-- Go to Supabase → Authentication → Users → Create User
-- Email: driver@yourshop.local  
-- Password: 1234 (or any 4+ digit PIN)
-- Then run:
INSERT INTO profiles (id, role, name) VALUES ('<uuid>', 'driver', 'Driver Name');
```

## 📊 Database Schema Overview

### Tables
- **profiles** - User roles (admin, driver)
- **products** - Flour packages (1kg, 2kg, 5kg, etc.)
- **shops** - Customer locations
- **route_sessions** - Daily driver routes
- **sales** - Individual transactions
- **payments** - Cash collected
- **returns** - Spoilage/damaged goods
- **expenses** - Driver costs

### Key Views
- **outstanding_balances** - Per-shop unpaid amounts

See `supabase-schema.sql` for complete schema with RLS policies.

## 🚀 Deployment

### Deploy Driver Portal to Vercel
```bash
cd frontend-driver
npm run build
# Then connect to Vercel (auto-deploys from GitHub)
```

### Deploy Admin Portal to Vercel
```bash
cd frontend-admin
npm run build
# Then connect to Vercel (auto-deploys from GitHub)
```

Both portals work on free Vercel tier. Supabase free tier supports your scale easily.

## 📱 PWA Installation

### On Tablet/Mobile (Driver Portal)
1. Open http://localhost:5174 (or deployed URL)
2. Click install icon (top-right, looks like ⬇️)
3. Select "Install app"
4. App appears on home screen
5. Works offline with full functionality

## 🔧 Troubleshooting

### "Missing environment variables"
- Check `.env.local` exists in both frontend folders
- Verify Supabase URL and anon key are correct
- No spaces or quotes

### "Failed to download master data"
- Check internet connection
- Verify Supabase credentials
- Check browser console for errors

### "Offline mode not working"
- Clear browser cache
- Reinstall app (PWA)
- Check that IndexedDB is enabled in browser

### "Can't login"
- Verify email/PIN in Supabase → Authentication → Users
- Check user has corresponding profile record
- Clear browser localStorage and try again

## 📈 Business Logic

### Outstanding Calculation
```
Outstanding = Total Sold - Total Paid
```

### Net Deposit (Driver end-of-day)
```
Net Deposit = Cash Collected - Expenses
```

### Spoilage/Loss Tracking
```
Total Loss = Sum of (quantity × unit_price) for spoiled items
```

## 🎓 Admin Setup Checklist

- [ ] Create Supabase account and project
- [ ] Run SQL schema
- [ ] Create admin and driver users
- [ ] Set product prices
- [ ] Add shops to the system
- [ ] Configure route order for drivers
- [ ] Set up Vercel for deployments
- [ ] Test offline functionality
- [ ] Brief drivers on PIN login

## 📚 Further Customization

### Add New Product Category
```sql
INSERT INTO products (name, size_kg, price_per_unit, is_active)
VALUES ('Whole Wheat 2kg', 2.0, 0.00, TRUE);
```

### Add New Shop
```sql
INSERT INTO shops (name, owner_name, phone, address, route_order, is_active)
VALUES ('Main Bazaar Store', 'Ahmed', '03001234567', '123 Main St', 1, TRUE);
```

### Custom Expense Categories
Edit `frontend-driver/src/pages/ExpenseEntry.tsx` → `CATEGORIES` array

## 🔑 Default Credentials

**Admin Portal**
- Email: `admin@flourmgmt.local`
- Password: `9999`

**Driver Portal**
- Email: `driver@flourmgmt.local`
- PIN: `1234`

⚠️ **CHANGE THESE after first login in production!**

## 📞 Support

- Supabase docs: https://supabase.com/docs
- React docs: https://react.dev
- Dexie.js docs: https://dexie.org
- Tailwind CSS: https://tailwindcss.com

## 📄 License

This project uses only free and open-source tools. Licensed under MIT.

---

**Last Updated**: June 2026
**Version**: 1.0.0
**Status**: Production Ready

