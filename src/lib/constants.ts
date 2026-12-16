export const LOAN_TYPES = [
  { id: 'daily', name: 'Daily Loans' },
  { id: 'monthly', name: 'Monthly Loans' },
  { id: 'pending', name: 'Pending Loans' },
];

export const FILE_CATEGORIES = {
  daily: ['Gajanand 1', 'Gajanand 2', 'Gajanand 3', 'Gajanand 4', 'Gajanand 5', 'Gajanand 6', 'Gajanand 7', 'Gajanand 8', 'Gajanand 9', 'Gajanand 10'],
  monthly: ['Monthly File 1', 'Monthly File 2', 'Monthly File 3', 'Monthly File 4',],
  pending: ['Pending File 1', 'Pending File 2', 'Pending File 3', 'Pending File 4', 'Pending File 5', 'Pending File 6']
};

// Category of the expense rows created automatically from each loan given.
export const LOAN_CATEGORY = 'L loan'
// Extra cash received in a file (Admin A/C → file → Payment Table), shown as Day Book income.
export const EXTRA_CASH_CATEGORY = 'Extra Cash';

// Suggested Day Book categories; any other category can be typed in.
export const DAYBOOK_CATEGORIES = {
  income: [
    'Collection', 'Interest', 'Commission', 'Capital', 'Other Income',
    'હફતા',
    // Same categories as the Personal Day Book.
    'ઓફિસ', 'ભાડુ', 'એક્સટ્રા', 'ઉધાર પરત', 'R&R',
  ],
  expense: [
    'Tea & Snacks',
    'Stationery',
    'Office Supplies',
    'Travel',
    'Fuel',
    'Salary',
    'Rent',
    'Electricity',
    'Phone & Internet',
    'Repairs',
    'Cleaning',
    'Other Expense',
    LOAN_CATEGORY,
    'ઉપાડ',
    // Same categories as the Personal Day Book.
    'ઘર ખર્ચ',
    'વીમા ખર્ચ',
    'EMI ખર્ચ',
    'દાન ખર્ચ',
    'ઓફિસ ખર્ચ',
    'પર્સનલ ખર્ચ',
    'રોકાણ ખર્ચ (પ્રોપર્ટી / ગોલ્ડ)',
    'અન્ય ખર્ચ',
    'ગાડી ખર્ચ',
    'પેટ્રોલ ખર્ચ',
    'ઝીલ ખર્ચ',
    'ભાવિકા ખર્ચ',
    'પાર્થ ખર્ચ',
    'મેડિકલ ખર્ચ',
    'સામાજિક વ્યવહાર ખર્ચ',
    'SIP ખર્ચ',
    'ઉધાર',
    'R&R',
  ],
} as const;

