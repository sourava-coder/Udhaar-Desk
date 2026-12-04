import React, { createContext, useContext, useState, useEffect, useRef, ReactNode } from 'react';
import { Customer, ShopInfo, ScreenId, TransactionType, Transaction, User } from '../types';
import {
  calculateCustomerBalance,
  calculateOldestPendingDays,
  calculateTotalDue,
  calculateWeeklyRecovered,
  getCustomerShareBaseUrl,
  generateCustomerShareUrl,
  generateCustomerShareToken,
  getWhatsAppWebUrl,
  generateWhatsAppBillMessage,
  generateWhatsAppReminderMessage,
} from '../utils/khataCalculations';
import { validateSignupData } from '../utils/userStorage';
import { sounds } from '../utils/soundEffects';
import { AppLanguage, Translations, translations } from '../utils/translations';
import { isSupabaseConfigured, supabase } from '../utils/supabase';

interface KhataContextType {
  // Language Support (Hindi, English, Odia)
  language: AppLanguage;
  setLanguage: (lang: AppLanguage) => void;
  t: Translations;

  // User Authentication & Management
  users: User[];
  currentUser: User | null;
  isAuthLoading: boolean;
  isCloudReady: boolean;
  cloudError: string | null;
  isCloudConfigured: boolean;
  isUserModalOpen: boolean;
  setIsUserModalOpen: (open: boolean) => void;
  login: (email: string, password?: string, captchaToken?: string) => Promise<{ success: boolean; error?: string }>;
  signup: (userData: {
    name: string;
    email: string;
    shopName: string;
    password?: string;
    captchaToken?: string;
    upiId?: string;
    address?: string;
  }) => Promise<{ success: boolean; error?: string; message?: string; user?: User }>;
  updateStoreProfile: (profile: {
    name: string;
    shopName: string;
    phone: string;
    upiId: string;
    address: string;
  }) => Promise<{ success: boolean; error?: string }>;
  changePassword: (currentPassword: string, newPassword: string, captchaToken?: string) => Promise<{ success: boolean; error?: string }>;
  logout: () => Promise<void>;
  deleteAccount: (userId: string) => Promise<void>;

  // Khata Data (Scoped to active real user)
  customers: Customer[];
  shopInfo: ShopInfo;
  currentScreen: ScreenId;
  selectedCustomerId: string | null;
  searchQuery: string;
  filterStatus: 'all' | 'overdue' | 'active' | 'cleared';
  isUpiModalOpen: boolean;
  isQrModalOpen: boolean;
  qrModalCustomer: Customer | null;
  toastMessage: string | null;

  // Actions
  setCurrentScreen: (screen: ScreenId) => void;
  setSelectedCustomerId: (id: string | null) => void;
  setSearchQuery: (query: string) => void;
  setFilterStatus: (status: 'all' | 'overdue' | 'active' | 'cleared') => void;
  setIsUpiModalOpen: (open: boolean) => void;
  setIsQrModalOpen: (open: boolean) => void;
  setQrModalCustomer: (customer: Customer | null) => void;
  updateShopInfo: (info: ShopInfo) => void;
  addCustomer: (name: string, phone: string, address?: string) => Customer;
  addTransaction: (params: {
    customerId: string;
    customer?: Customer;
    type: TransactionType;
    amount: number;
    items: string;
    date: string;
    sendWhatsApp?: boolean;
  }) => { transaction: Transaction; customer: Customer; waUrl?: string };
  quickRecordJama: (customerId: string, amount: number) => void;
  deleteTransaction: (customerId: string, transactionId: string) => void;
  deleteCustomer: (customerId: string) => void;
  showToast: (msg: string) => void;
  getCustomerShareUrl: (customerId: string) => string | undefined;
  openWhatsAppReminder: (customerId: string) => void;
  openUpiQrForCustomer: (customerId: string) => void;
  resetToDefaultData: () => void;

  // Computed summary
  totalDue: number;
  weeklyRecovered: number;
  overdueCount: number;
  totalCustomersCount: number;
}

const KhataContext = createContext<KhataContextType | undefined>(undefined);

export const KhataProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  // Language Support (Hindi, English, Odia)
  const [language, setLanguageState] = useState<AppLanguage>(() => {
    try {
      const saved = localStorage.getItem('udhaardesk_lang');
      if (saved === 'en' || saved === 'hi' || saved === 'or') return saved;
    } catch {
      // fallback
    }
    return 'en';
  });

  const setLanguage = (lang: AppLanguage) => {
    setLanguageState(lang);
    try {
      localStorage.setItem('udhaardesk_lang', lang);
    } catch {
      // ignore
    }
  };

  const t = translations[language] || translations.hi;

  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [isAuthLoading, setIsAuthLoading] = useState(isSupabaseConfigured);
  const [readyUserId, setReadyUserId] = useState<string | null>(null);
  const [cloudError, setCloudError] = useState<string | null>(null);
  const currentUserId = currentUser?.id;
  const users = currentUser ? [currentUser] : [];

  const [isUserModalOpen, setIsUserModalOpen] = useState(false);

  const [customers, setCustomers] = useState<Customer[]>([]);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const customersRef = useRef<Customer[]>([]);
  const shopInfoRef = useRef<ShopInfo>({
    name: 'Meri Dukaan',
    upiId: 'dukaan@upi',
    phone: '',
    address: '',
  });
  const [shopInfo, setShopInfo] = useState<ShopInfo>({
    name: 'Meri Dukaan',
    upiId: 'dukaan@upi',
    phone: '',
    address: '',
  });

  const [currentScreen, setCurrentScreen] = useState<ScreenId>('home');
  const [selectedCustomerId, setSelectedCustomerId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterStatus, setFilterStatus] = useState<'all' | 'overdue' | 'active' | 'cleared'>('all');
  const [isUpiModalOpen, setIsUpiModalOpen] = useState(false);
  const [isQrModalOpen, setIsQrModalOpen] = useState(false);
  const [qrModalCustomer, setQrModalCustomer] = useState<Customer | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage((prev) => (prev === msg ? null : prev));
    }, 3200);
  };

  const toUser = (authUser: {
    id: string;
    email?: string;
    phone?: string;
    created_at?: string;
    user_metadata?: Record<string, unknown>;
  }): User => {
    const metadata = authUser.user_metadata || {};
    const phoneNumber = (authUser.phone || '').replace(/^\+91/, '').replace(/\D/g, '');
    return {
      id: authUser.id,
      name: String(metadata.name || ''),
      email: authUser.email || '',
      phone: String(metadata.shop_phone || phoneNumber),
      shopName: String(metadata.shop_name || ''),
      upiId: String(metadata.upi_id || ''),
      address: String(metadata.address || ''),
      createdAt: (authUser.created_at || new Date().toISOString()).split('T')[0],
    };
  };

  useEffect(() => {
    if (!supabase) {
      setIsAuthLoading(false);
      return;
    }

    let isMounted = true;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      if (isMounted) {
        setCurrentUser(session?.user ? toUser(session.user) : null);
        setIsAuthLoading(false);
      }
    });

    void supabase.auth.getSession().then(({ data, error }) => {
      if (!isMounted) return;
      if (error) setCloudError(error.message);
      setCurrentUser(data.session?.user ? toUser(data.session.user) : null);
      setIsAuthLoading(false);
    });

    return () => {
      isMounted = false;
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    setSelectedCustomerId(null);
  }, [currentUserId]);

  const persistStoreData = (
    nextCustomers: Customer[],
    nextShopInfo: ShopInfo,
  ): Promise<void> => {
    if (!supabase || !currentUser) return Promise.resolve();

    const client = supabase;
    const userId = currentUser.id;
    const snapshot = {
      user_id: userId,
      customers: nextCustomers,
      shop_info: nextShopInfo,
      updated_at: new Date().toISOString(),
    };

    const save = async () => {
      let lastError: string | null = null;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          const { error } = await client.from('store_data').upsert(snapshot);
          if (!error) {
            setCloudError(null);
            return;
          }
          lastError = error.message;
        } catch (error) {
          lastError = error instanceof Error ? error.message : 'Unknown error';
        }
        if (attempt < 3) {
          await new Promise((resolve) => setTimeout(resolve, attempt * 500));
        }
      }

      if (lastError) {
        setCloudError(`Cloud save failed: ${lastError}`);
        showToast(`Could not save to cloud: ${lastError}`);
      }
    };

    saveQueueRef.current = saveQueueRef.current.then(save, save);
    return saveQueueRef.current;
  };

  const commitCustomers = (updater: (previous: Customer[]) => Customer[]) => {
    const next = updater(customersRef.current);
    customersRef.current = next;
    setCustomers(next);
    if (currentUser && readyUserId === currentUser.id) {
      void persistStoreData(next, shopInfoRef.current);
    }
  };

  useEffect(() => {
    if (!currentUser || !supabase) {
      setCustomers([]);
      setReadyUserId(null);
      setCloudError(null);
      setSelectedCustomerId(null);
      if (!currentUser) {
        setShopInfo({ name: 'Meri Dukaan', upiId: 'dukaan@upi', phone: '', address: '' });
      }
      return;
    }

    let isMounted = true;
    setReadyUserId(null);
    setCloudError(null);

    const client = supabase;
    const loadStoreData = async () => {
      try {
        const { data, error } = await client
          .from('store_data')
          .select('customers, shop_info')
          .eq('user_id', currentUser.id)
          .maybeSingle();

        if (!isMounted) return;
        if (error) {
          setCloudError(`Cloud data load failed: ${error.message}`);
          return;
        }

        if (data) {
          const loadedCustomers = (data.customers as Customer[]) || [];
          const loadedShopInfo = (data.shop_info as ShopInfo) || {
            name: currentUser.shopName,
            upiId: currentUser.upiId || '',
            phone: currentUser.phone,
            address: currentUser.address || '',
          };
          customersRef.current = loadedCustomers;
          shopInfoRef.current = loadedShopInfo;
          setCustomers(loadedCustomers);
          setShopInfo(loadedShopInfo);
        } else {
          const initialShop: ShopInfo = {
            name: currentUser.shopName,
            upiId: currentUser.upiId || '',
            phone: currentUser.phone,
            address: currentUser.address || '',
          };
          customersRef.current = [];
          shopInfoRef.current = initialShop;
          setCustomers([]);
          setShopInfo(initialShop);
          const { error: insertError } = await client.from('store_data').insert({
            user_id: currentUser.id,
            customers: [],
            shop_info: initialShop,
          });
          if (!isMounted) return;
          if (insertError) {
            setCloudError(`Cloud data setup failed: ${insertError.message}`);
            return;
          }
        }

        setReadyUserId(currentUser.id);
      } catch (error) {
        if (isMounted) {
          setCloudError(`Cloud data load failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
        }
      }
    };

    void loadStoreData();
    return () => {
      isMounted = false;
    };
  }, [currentUser]);

  // Auth: Login
  const login = async (email: string, password?: string, captchaToken?: string) => {
    if (!supabase) {
      return { success: false, error: 'Supabase is not configured. Add the project URL and anon key to .env.local.' };
    }
    const cleanEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) || !password) {
      return { success: false, error: 'Enter a valid email address and password.' };
    }
    const { data, error } = await supabase.auth.signInWithPassword({
      email: cleanEmail,
      password: password.trim(),
      options: { captchaToken },
    });
    if (error) return { success: false, error: error.message };
    const user = toUser(data.user);
    setSelectedCustomerId(null);
    setCurrentScreen('home');
    setCurrentUser(user);
    showToast(`Namaste ${user.name}! ${user.shopName} me aapka swagat hai.`);
    return { success: true };
  };

  // Auth: Sign Up
  const signup = async (userData: {
    name: string;
    email: string;
    shopName: string;
    password?: string;
    captchaToken?: string;
    upiId?: string;
    address?: string;
  }) => {
    if (!supabase) {
      return { success: false, error: 'Supabase is not configured. Add the project URL and anon key to .env.local.' };
    }
    const validation = validateSignupData(userData);
    if (!validation.valid) {
      return { success: false, error: validation.error };
    }

    const cleanEmail = userData.email.trim().toLowerCase();
    const { data, error } = await supabase.auth.signUp({
      email: cleanEmail,
      password: userData.password?.trim() || '',
      options: {
        captchaToken: userData.captchaToken,
        data: {
          name: userData.name.trim(),
          shop_name: userData.shopName.trim(),
          upi_id: userData.upiId?.trim() || '',
          address: userData.address?.trim() || '',
        },
      },
    });
    if (error) {
      if (error.message.toLowerCase().includes('email signups are disabled')) {
        return {
          success: false,
          error: 'Email signups are disabled in Supabase. In Supabase Dashboard, open Authentication → Sign In / Providers → Email and enable email signups.',
        };
      }
      return { success: false, error: error.message };
    }
    if (!data.session || !data.user) {
      return {
        success: true,
        message: `Check ${cleanEmail} for a confirmation link, then sign in with your email and password.`,
      };
    }
    const newUser = toUser(data.user);
    setSelectedCustomerId(null);
    setCurrentScreen('home');
    setCurrentUser(newUser);
    showToast(`Naya khata safal! Swagat hai, ${newUser.name}!`);
    return { success: true, user: newUser };
  };

  const updateStoreProfile = async (profile: {
    name: string;
    shopName: string;
    phone: string;
    upiId: string;
    address: string;
  }) => {
    if (!supabase || !currentUser) {
      return { success: false, error: 'You must be signed in to update your store profile.' };
    }
    if (readyUserId !== currentUser.id) {
      return { success: false, error: 'Wait for your store data to finish loading, then try again.' };
    }

    const updatedShopName = profile.shopName.trim();
    const updatedOwnerName = profile.name.trim();
    if (!updatedShopName || !updatedOwnerName) {
      return { success: false, error: 'Your name and store name are required.' };
    }

    const nextShopInfo: ShopInfo = {
      name: updatedShopName,
      upiId: profile.upiId.trim(),
      phone: profile.phone.trim(),
      address: profile.address.trim(),
    };

    try {
      const { data: savedProfile, error: saveError } = await supabase
        .from('store_data')
        .update({ shop_info: nextShopInfo, updated_at: new Date().toISOString() })
        .eq('user_id', currentUser.id)
        .select('user_id')
        .maybeSingle();
      if (saveError) return { success: false, error: `Could not save store details: ${saveError.message}` };
      if (!savedProfile) return { success: false, error: 'Your store profile record was not found. Refresh and try again.' };

      const { data, error } = await supabase.auth.updateUser({
        data: {
          name: updatedOwnerName,
          shop_name: updatedShopName,
          shop_phone: profile.phone.trim(),
          upi_id: profile.upiId.trim(),
          address: profile.address.trim(),
        },
      });
      if (error) {
        const { error: rollbackError } = await supabase
          .from('store_data')
          .update({ shop_info: shopInfo, updated_at: new Date().toISOString() })
          .eq('user_id', currentUser.id);
        return {
          success: false,
          error: rollbackError
            ? `${error.message} Store details could not be rolled back: ${rollbackError.message}`
            : error.message,
        };
      }

      const updatedUser = toUser(data.user);
      setCurrentUser(updatedUser);
      shopInfoRef.current = nextShopInfo;
      setShopInfo(nextShopInfo);
      showToast(t.storeProfileUpdated);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Could not update store profile.' };
    }
  };

  const changePassword = async (currentPassword: string, newPassword: string, captchaToken?: string) => {
    if (!supabase || !currentUser?.email) {
      return { success: false, error: 'A signed-in email account is required to change the password.' };
    }
    if (newPassword.length < 6) {
      return { success: false, error: 'Password must be at least 6 characters.' };
    }

    try {
      const { error: verifyError } = await supabase.auth.signInWithPassword({
        email: currentUser.email,
        password: currentPassword,
        options: { captchaToken },
      });
      if (verifyError) return { success: false, error: 'Current password is incorrect.' };

      const { error } = await supabase.auth.updateUser({ password: newPassword });
      if (error) return { success: false, error: error.message };

      showToast(t.passwordUpdated);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Could not change password.' };
    }
  };

  // Auth: Logout
  const logout = async () => {
    if (!supabase) return;
    try {
      const { error } = await supabase.auth.signOut();
      if (error) {
        showToast(`Logout failed: ${error.message}`);
        return;
      }
      setCurrentUser(null);
      customersRef.current = [];
      shopInfoRef.current = { name: 'Meri Dukaan', upiId: 'dukaan@upi', phone: '', address: '' };
      setSelectedCustomerId(null);
      setCurrentScreen('home');
      setIsUserModalOpen(false);
      showToast('Aap log out ho gaye hain.');
    } catch (error) {
      showToast(`Logout failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  };

  const deleteAccount = async (userId: string) => {
    if (!supabase || currentUser?.id !== userId) return;
    try {
      const { error } = await supabase.rpc('delete_my_account');
      if (error) {
        showToast(`Account deletion failed: ${error.message}`);
        return;
      }
      await supabase.auth.signOut({ scope: 'local' });
      setCurrentUser(null);
      customersRef.current = [];
      shopInfoRef.current = { name: 'Meri Dukaan', upiId: 'dukaan@upi', phone: '', address: '' };
      setCustomers([]);
      setSelectedCustomerId(null);
      setCurrentScreen('home');
      setIsUserModalOpen(false);
      showToast('Store account deleted successfully.');
    } catch (error) {
      showToast(`Account deletion failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  };

  const updateShopInfo = (info: ShopInfo) => {
    shopInfoRef.current = info;
    setShopInfo(info);
    if (currentUser && readyUserId === currentUser.id) {
      void persistStoreData(customersRef.current, info);
    }
    showToast('Dukaan UPI & details save ho gayi!');
  };

  const getShareBaseUrl = () => {
    return getCustomerShareBaseUrl(import.meta.env.VITE_APP_URL, window.location.href);
  };

  const addCustomer = (name: string, phone: string, address?: string): Customer => {
    const uniqueId = typeof crypto?.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const newCust: Customer = {
      id: 'c_' + uniqueId,
      name: name.trim(),
      phone: phone.trim(),
      address: address?.trim(),
      createdAt: new Date().toISOString().split('T')[0],
      transactions: [],
    };
    commitCustomers((prev) => [newCust, ...prev.filter((customer) => customer.id !== newCust.id)]);
    return newCust;
  };

  const addTransaction = ({
    customerId,
    customer: customerSeed,
    type,
    amount,
    items,
    date,
    sendWhatsApp = true,
  }: {
    customerId: string;
    customer?: Customer;
    type: TransactionType;
    amount: number;
    items: string;
    date: string;
    sendWhatsApp?: boolean;
  }) => {
    const uniqueTransactionId = typeof crypto?.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const newTx: Transaction = {
      id: 't_' + uniqueTransactionId,
      type,
      amount: Math.abs(amount),
      items: items.trim() || (type === 'UDHAAR' ? 'Kirana Samaan' : 'Cash / UPI Jama'),
      date: date || new Date().toISOString().split('T')[0],
      createdAt: Date.now(),
    };

    const existingCustomer = customersRef.current.find((c) => c.id === customerId) || customerSeed;
    const updatedCustomer = existingCustomer
      ? {
          ...existingCustomer,
          shareToken: sendWhatsApp
            ? existingCustomer.shareToken || generateCustomerShareToken()
            : existingCustomer.shareToken,
          transactions: [...existingCustomer.transactions, newTx],
        }
      : undefined;
    const newBalance = updatedCustomer
      ? calculateCustomerBalance(updatedCustomer.transactions)
      : 0;

    if (updatedCustomer) {
      commitCustomers((prev) => {
        const found = prev.some((c) => c.id === customerId);
        return found
          ? prev.map((c) => (c.id === customerId ? updatedCustomer : c))
          : [updatedCustomer, ...prev];
      });
    }

    // Audio feedback
    if (type === 'JAMA') {
      sounds.playCashRegister();
      showToast(`₹${amount} Jama likh liya gaya!`);
    } else {
      sounds.playUdhaarRecorded();
      showToast(`₹${amount} Udhaar likh liya gaya!`);
    }

    let waUrl: string | undefined;
    const targetCustomer = updatedCustomer;

    if (targetCustomer && sendWhatsApp && targetCustomer.phone) {
      const shareBaseUrl = getShareBaseUrl();
      const ledgerUrl = targetCustomer.shareToken && shareBaseUrl
        ? generateCustomerShareUrl(targetCustomer.shareToken, shareBaseUrl)
        : undefined;
      if (!ledgerUrl) {
        showToast('Udhaar saved. Set VITE_APP_URL to your public app address to include a live ledger link.');
      }
      const msg = generateWhatsAppBillMessage(targetCustomer, newTx, shopInfo, newBalance, ledgerUrl);
      waUrl = getWhatsAppWebUrl(targetCustomer.phone, msg);
    }

    return {
      transaction: newTx,
      customer: targetCustomer!,
      waUrl,
    };
  };

  const quickRecordJama = (customerId: string, amount: number) => {
    addTransaction({
      customerId,
      type: 'JAMA',
      amount,
      items: 'Dukaan par jama kiya (Cash/UPI)',
      date: new Date().toISOString().split('T')[0],
      sendWhatsApp: false,
    });
  };

  const deleteTransaction = (customerId: string, transactionId: string) => {
    commitCustomers((prev) =>
      prev.map((c) => {
        if (c.id === customerId) {
          return {
            ...c,
            transactions: c.transactions.filter((t) => t.id !== transactionId),
          };
        }
        return c;
      })
    );
    showToast('Entry delete ho gayi');
  };

  const deleteCustomer = (customerId: string) => {
    commitCustomers((prev) => prev.filter((c) => c.id !== customerId));
    if (selectedCustomerId === customerId) {
      setSelectedCustomerId(null);
      setCurrentScreen('home');
    }
    showToast('Grahak khata hata diya gaya');
  };

  const getCustomerShareUrl = (customerId: string) => {
    const customer = customers.find((c) => c.id === customerId);
    if (!customer) return undefined;

    const shareBaseUrl = getShareBaseUrl();
    if (!shareBaseUrl) return undefined;

    const shareToken = customer.shareToken || generateCustomerShareToken();
    if (!shareToken) {
      showToast('Secure ledger links are unavailable in this browser.');
      return undefined;
    }
    if (!customer.shareToken) {
      commitCustomers((prev) =>
        prev.map((c) => (c.id === customerId ? { ...c, shareToken } : c))
      );
    }
    return generateCustomerShareUrl(shareToken, shareBaseUrl);
  };

  const openWhatsAppReminder = (customerId: string) => {
    const cust = customers.find((c) => c.id === customerId);
    if (!cust) return;
    const balance = calculateCustomerBalance(cust.transactions);
    const days = calculateOldestPendingDays(cust.transactions);
    const ledgerUrl = getCustomerShareUrl(customerId);
    const msg = generateWhatsAppReminderMessage(cust, balance, days, shopInfo, ledgerUrl);
    const waUrl = getWhatsAppWebUrl(cust.phone, msg);
    window.open(waUrl, '_blank', 'noopener,noreferrer');
    showToast(
      ledgerUrl
        ? `WhatsApp taqaza bheja ja raha hai: ${cust.name}`
        : 'Reminder opened without a live ledger link. Set VITE_APP_URL to your public app address.'
    );
  };

  const openUpiQrForCustomer = (customerId: string) => {
    const cust = customers.find((c) => c.id === customerId);
    if (!cust) return;
    setQrModalCustomer(cust);
    setIsQrModalOpen(true);
  };

  const resetToDefaultData = () => {
    if (!currentUser) return;
    const initialShop: ShopInfo = {
      name: currentUser.shopName,
      upiId: currentUser.upiId || '',
      phone: currentUser.phone,
      address: currentUser.address || '',
    };
    customersRef.current = [];
    shopInfoRef.current = initialShop;
    setCustomers([]);
    setShopInfo(initialShop);
    if (readyUserId === currentUser.id) {
      void persistStoreData([], initialShop);
    }
    showToast('Data reset ho gaya (0 grahak)!');
  };

  // Computed metrics
  const totalDue = calculateTotalDue(customers);
  const weeklyRecovered = calculateWeeklyRecovered(customers);
  const overdueCount = customers.filter(
    (c) => calculateCustomerBalance(c.transactions) > 0 && calculateOldestPendingDays(c.transactions) >= 30
  ).length;

  return (
    <KhataContext.Provider
      value={{
        language,
        setLanguage,
        t,

        users,
        currentUser,
        isAuthLoading,
        isCloudReady: !currentUser || readyUserId === currentUser.id,
        cloudError,
        isCloudConfigured: isSupabaseConfigured,
        isUserModalOpen,
        setIsUserModalOpen,
        login,
        signup,
        updateStoreProfile,
        changePassword,
        logout,
        deleteAccount,

        customers,
        shopInfo,
        currentScreen,
        selectedCustomerId,
        searchQuery,
        filterStatus,
        isUpiModalOpen,
        isQrModalOpen,
        qrModalCustomer,
        toastMessage,

        setCurrentScreen,
        setSelectedCustomerId,
        setSearchQuery,
        setFilterStatus,
        setIsUpiModalOpen,
        setIsQrModalOpen,
        setQrModalCustomer,
        updateShopInfo,
        addCustomer,
        addTransaction,
        quickRecordJama,
        deleteTransaction,
        deleteCustomer,
        showToast,
        getCustomerShareUrl,
        openWhatsAppReminder,
        openUpiQrForCustomer,
        resetToDefaultData,

        totalDue,
        weeklyRecovered,
        overdueCount,
        totalCustomersCount: customers.length,
      }}
    >
      {children}
    </KhataContext.Provider>
  );
};

export function useKhata() {
  const context = useContext(KhataContext);
  if (!context) {
    throw new Error('useKhata must be used within a KhataProvider');
  }
  return context;
}
