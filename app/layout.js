import './globals.css';

export const metadata = { title: 'Lead Staging | Lapiz Blue', description: 'Review leads before they go to Zoho CRM' };
export const viewport = { width: 'device-width', initialScale: 1, themeColor: '#030814' };

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        {/* Plus Jakarta Sans for everything: clean, rounded, easy to read on a dashboard */}
        <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
      </head>
      <body><div className="backdrop" aria-hidden="true" /><div className="grain" aria-hidden="true" />{children}</body>
    </html>
  );
}
