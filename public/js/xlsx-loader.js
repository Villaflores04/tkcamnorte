// Loads the Excel helper (SheetJS) the first time it is needed.
let xlsxLoading = null;
export function loadXlsx() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  if (!xlsxLoading) {
    xlsxLoading = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
      script.onload = () => resolve(window.XLSX);
      script.onerror = () => { xlsxLoading = null; reject(new Error('Excel support could not be loaded. Check your connection, or use a .csv file instead.')); };
      document.head.appendChild(script);
    });
  }
  return xlsxLoading;
}
