#!/usr/bin/env python3
"""
NSE Stock Analysis API Server
Run this script to start the API server
"""

import subprocess
import sys
import os

import argparse

def main():
    # Setup argument parser
    parser = argparse.ArgumentParser(description="Start the NSE Stock Analysis API Server")
    parser.add_argument("--port", type=str, default="8001", help="Port to run the server on (default: 8001)")
    args = parser.parse_args()

    print("="*80)
    print("NSE STOCK ANALYSIS - API SERVER")
    print("="*80)
    print()
    print(f"Starting API server on port {args.port}...")
    print()
    
    # Add current directory to PYTHONPATH to ensure 'app' module is found
    env = os.environ.copy()
    env["PYTHONPATH"] = os.getcwd()

    try:
        # Run uvicorn with specific reload directories only
        subprocess.run([
            sys.executable, "-m", "uvicorn",
            "app.api:app",
            "--reload",
            "--reload-dir", "app",
            "--reload-dir", "templates", 
            "--reload-dir", "static",
            "--host", "127.0.0.1",
            "--port", args.port,
            "--timeout-keep-alive", "500",
            "--h11-max-incomplete-event-size", "16777216",
            "--log-level", "warning"
        ], env=env)
    except KeyboardInterrupt:
        print("\n\nServer stopped by user")
        sys.exit(0)
    except Exception as e:
        print(f"\nError starting server: {e}")
        sys.exit(1)

if __name__ == "__main__":
    main()
