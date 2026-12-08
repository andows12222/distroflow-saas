# QUICK START GUIDE

## ⚡ 5-Minute Setup

### 1. Create Supabase Project
- Go to https://supabase.com
- Click "New Project"
- Name it "flour-mgmt"
- Wait for provisioning (~2 min)

### 2. Run SQL Schema
- In Supabase, go to SQL Editor
- Copy entire content from `supabase-schema.sql`
- Paste and run
- Wait for completion

### 3. Create Users
In Supabase Dashboard → Authentication → Users → Create User:

**Admin:**
- Email: `admin@flourmgmt.local`
- Password: `9999`
- Auto-confirm

**Driver:**
- Email: `driver@flourmgmt.local`
- Password: `1234`
- Auto-confirm

### 4. Get Credentials
- Supabase Dashboard → Settings → API
- Copy Project URL (VITE_SUPABASE_URL)
- Copy anon public key (VITE_SUPABASE_ANON_KEY)

### 5. Setup .env Files

**frontend-driver/.env.local:**
```
VITE_SUPABASE_URL=https://your-url.supabase.co
VITE_SUPABASE_ANON_KEY=your-key
```

**frontend-admin/.env.local:**
```
VITE_SUPABASE_URL=https://your-url.supabase.co
VITE_SUPABASE_ANON_KEY=your-key
```

### 6. Insert User Profiles

In Supabase SQL Editor:

```sql
-- Replace UUIDs with actual user IDs from Authentication → Users
INSERT INTO profiles (id, role, name) VALUES ('<admin-uuid>', 'admin', 'Admin');
INSERT INTO profiles (id, role, name) VALUES ('<driver-uuid>', 'driver', 'Driver');
```

### 7. Install & Run
```bash
npm run install-all
npm run dev:admin    # Terminal 1 - port 5173
npm run dev:driver   # Terminal 2 - port 5174
```

### 8. Login & Test
- **Admin**: http://localhost:5173
  - Email: `admin@flourmgmt.local`
  - Password: `9999`
  
- **Driver**: http://localhost:5174
  - PIN: `1234`

## ✅ Key Features Implemented

### Driver Portal (PWA)
- [x] PIN-based login for tablets
- [x] Daily route dashboard with shop list
- [x] Sale entry per shop (multi-product)
- [x] Returns/spoilage tracking
- [x] Payment collection (full/partial/outstanding)
- [x] Expense logging (4 categories)
- [x] Day summary with totals
- [x] Offline-first (works without internet)
- [x] Auto-sync when online
- [x] Install as app on tablet

### Admin Portal
- [x] Email/password login
- [x] Dashboard with KPIs (sales, collections, outstanding, losses)
- [x] Outstanding balances by shop
- [x] Product management (prices, activation)
- [x] Daily/Weekly/Monthly reports
- [x] PDF export for reports
- [x] Navigation between sections

### Backend/Database (Supabase)
- [x] PostgreSQL with proper schema
- [x] Row-level security (drivers see only their data)
- [x] Real-time sync ready
- [x] Indexes for performance
- [x] Materialized view for outstanding balances

## 🎯 Next Steps for Production

1. **Update Default Passwords**
   - Change admin password from `9999`
   - Change driver PIN from `1234`
   - Create individual user accounts

2. **Add Real Data**
   - Add shops to the system
   - Set actual product prices
   - Configure driver routes (route_order)

3. **Deploy to Production**
   - Push to GitHub
   - Connect to Vercel
   - Both frontends deploy automatically

4. **Train Drivers**
   - Show them how to use tablet portal
   - Offline workflow
   - How to do day summary

5. **Customize (Optional)**
   - Add company logo
   - Change colors in Tailwind config
   - Add more expense categories

## 📱 Mobile/Tablet Usage

**Driver Portal is a PWA (Progressive Web App):**

### On Android Tablet:
1. Open http://localhost:5174 in Chrome
2. Tap menu (3 dots) → "Install app"
3. App appears on home screen
4. Works offline perfectly

### On iPad:
1. Open in Safari
2. Tap Share → "Add to Home Screen"
3. Works offline

## 🔍 Testing Offline

1. Open Driver portal
2. Open DevTools (F12)
3. Go to Network tab
4. Check "Offline" box
5. Try adding sales, expenses
6. Everything still works!
7. Uncheck "Offline"
8. Data auto-syncs to Supabase

## 🐛 Common Issues

**"Missing Supabase env variables"**
- Check .env.local exists in both frontends
- No spaces or typos
- Restart dev server after changes

**"Failed to login"**
- Check credentials in Supabase Users list
- Verify profiles table has the user
- Clear browser cache

**"Offline mode not working"**
- Check that IndexedDB is not disabled
- Clear browser storage
- Reinstall app (PWA)

## 📞 Getting Help

- **Supabase Issues**: https://supabase.com/docs
- **React Errors**: Check browser console (F12)
- **Database Schema**: See `supabase-schema.sql` for comments

## 🎉 Congratulations!

Your Flour Distribution System is ready to use. Start with test data, then roll out to your team!

**Driver Portal**: Works offline, perfect for tablets
**Admin Portal**: Real-time dashboard, comprehensive reporting
