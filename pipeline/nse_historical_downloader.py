import os
import sys
import time
import random
import csv
from datetime import datetime, timedelta
from curl_cffi import requests, CurlHttpVersion

# NSE Symbols ported from C# logic
symbols = ["20MICRONS","21STCENMGM","360ONE","3BBLACKBIO","3IINFOLTD","3MINDIA","3PLAND","5PAISA","63MOONS"]
# Start from 2016
START_DATE = datetime(2016, 1, 1)

# Till yesterday
END_DATE = datetime.now() - timedelta(days=1)


def save_json_data_to_csv(data_element, file_name):
    """
    Saves JSON data records to a CSV file.
    Exactly replicates C# SaveJsonDataToCsv logic.
    """
    data_dir = os.path.join(os.getcwd(), "data")
    os.makedirs(data_dir, exist_ok=True)
    file_path = os.path.join(data_dir, file_name)

    if not data_element:
        print("   No records found.")
        return

    # CSV Headers from first row keys
    headers = list(data_element[0].keys())

    # Write to CSV using Python's standard csv library to handle all escaping and quoting
    with open(file_path, "w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f, quoting=csv.QUOTE_ALL)
        writer.writerow(headers)
        for row in data_element:
            row_values = []
            for header in headers:
                val = row.get(header, "")
                row_values.append(str(val))
            writer.writerow(row_values)

    print(f"   CSV Saved: {file_path}")


def extract_data(res):
    """
    Extract data list from raw response.
    Exactly replicates C# JsonElement parsing.
    """
    if res is None:
        return None
    if isinstance(res, list):
        return res
    if isinstance(res, dict) and "data" in res:
        return res["data"]
    return None


def fetch_nse_data_and_save_csv(session, url, file_name):
    """
    Fetches NSE API, extracts array or data object, and saves it.
    Exactly replicates C# FetchNseDataAndSaveCsvAsync logic.
    """
    # First request to get cookies
    try:
        session.get("https://www.nseindia.com", timeout=15)
    except Exception as e:
        print(f"   Warning warming session: {e}")

    # Actual NSE API call
    r = session.get(url, timeout=30)
    r.raise_for_status()

    raw_json = r.json()
    data = extract_data(raw_json)

    if data is not None and isinstance(data, list):
        save_json_data_to_csv(data, file_name)
    else:
        print("   Unexpected JSON format.")
        print(str(raw_json)[:300])


def parse_date(date_str):
    """
    Parses '18-May-2026' to datetime object for sorting.
    """
    try:
        return datetime.strptime(date_str, "%d-%b-%Y")
    except Exception:
        return datetime.min


def main():
    print("=================================================================")
    print("NSE HISTORICAL DOWNLOADER - PORTED FROM C# (QUARTERLY SPLIT)")
    print("=================================================================")
    
    # Create robust curl_cffi Session exactly like our downloader for maximum speed and anti-blocking
    session = requests.Session(impersonate="chrome120", http_version=CurlHttpVersion.V1_1)
    
    # Warm up session first
    try:
        session.get("https://www.nseindia.com", timeout=20)
        print("[SESSION] Warmed up successfully.")
    except Exception as e:
        print(f"[SESSION] Warmup warning: {e}")

    # Set up smart progress tracking file inside data/ directory
    data_dir = os.path.join(os.getcwd(), "data")
    os.makedirs(data_dir, exist_ok=True)
    progress_file = os.path.join(data_dir, ".completed_symbols.txt")

    completed_symbols = set()
    if os.path.exists(progress_file):
        with open(progress_file, "r", encoding="utf-8") as f:
            completed_symbols = set(line.strip() for line in f if line.strip())
        print(f"[RESUME] Loaded {len(completed_symbols)} completed symbols from history.")

    for idx, symbol in enumerate(symbols):
        if symbol in completed_symbols:
            print(f"[SKIP] {symbol} already fully downloaded.")
            continue

        # Periodically refresh session cookies once every 5 companies to keep session alive
        if idx % 5 == 0:
            try:
                session.get("https://www.nseindia.com", timeout=5)
                print("[SESSION] Cookies refreshed.")
            except Exception:
                pass

        print(f"\nStarting download for {symbol}")

        # Download backward from 2026 to 2016 to dynamically detect listing year
        # and skip empty pre-listing years completely!
        for year in range(END_DATE.year, START_DATE.year - 1, -1):
            year_records = []
            seen_dates = set()

            is_leap = (year % 4 == 0 and (year % 100 != 0 or year % 400 == 0))
            feb_end = "29-02" if is_leap else "28-02"

            chunks = [
                ("01-01", feb_end),
                ("01-03", "30-04"),
                ("01-05", "30-06"),
                ("01-07", "31-08"),
                ("01-09", "31-10"),
                ("01-11", "31-12")
            ]

            for start_dm, end_dm in chunks:
                from_date = datetime.strptime(f"{start_dm}-{year}", "%d-%m-%Y")
                to_date = datetime.strptime(f"{end_dm}-{year}", "%d-%m-%Y")

                # Don't request future dates
                if from_date > END_DATE:
                    continue

                if to_date > END_DATE:
                    to_date = END_DATE

                from_date_str = from_date.strftime("%d-%m-%Y")
                to_date_str = to_date.strftime("%d-%m-%Y")

                # Passing series="" (empty string) automatically retrieves all active series combined!
                url = (
                    f"https://www.nseindia.com/api/NextApi/apiClient/GetQuoteApi"
                    f"?functionName=getHistoricalTradeData"
                    f"&symbol={symbol}"
                    f"&series="
                    f"&fromDate={from_date_str}"
                    f"&toDate={to_date_str}"
                )

                print(f"   Downloading {symbol} ({from_date_str} to {to_date_str})")

                try:
                    r = session.get(url, timeout=30)
                    r.raise_for_status()

                    raw_json = r.json()
                    data = extract_data(raw_json)

                    if data is not None and isinstance(data, list):
                        for row in data:
                            date_str = row.get("mtimestamp") or row.get("mTIMESTAMP")
                            if date_str and date_str not in seen_dates:
                                seen_dates.add(date_str)
                                year_records.append(row)
                    else:
                        print("   Unexpected JSON format.")
                        print(str(raw_json)[:300])

                except Exception as e:
                    print(f"   Error fetching chunk {from_date_str} to {to_date_str}: {e}")

                # Sleep between requests to avoid NSE rate limits
                time.sleep(random.uniform(0.2, 0.5))

            if year_records:
                # Sort descending by date
                year_records.sort(key=lambda x: parse_date(x.get("mtimestamp") or x.get("mTIMESTAMP")), reverse=True)
                save_json_data_to_csv(year_records, f"{symbol}_{year}_History.csv")
            else:
                print(f"   No records found for {symbol} in {year}. Pre-listing period reached; skipping older years.")
                break

        # Mark as completed and save to progress file
        with open(progress_file, "a", encoding="utf-8") as f:
            f.write(f"{symbol}\n")
        completed_symbols.add(symbol)
        print(f"{symbol} completed.")

    print("\nAll downloads completed.")


if __name__ == "__main__":
    main()