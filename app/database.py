"""
Database connection utilities
"""

import os
import psycopg2
from psycopg2.pool import SimpleConnectionPool
from datetime import datetime
from dotenv import load_dotenv
from app.status import TradeStatus, get_status_name

load_dotenv()

# Connection pool
connection_pool = None

def init_db_pool():
    """Initialize database connection pool"""
    global connection_pool
    try:
        connection_pool = SimpleConnectionPool(
            1, 20,
            host=os.getenv("DB_HOST", "localhost"),
            port=int(os.getenv("DB_PORT", 5432)),
            database=os.getenv("DB_NAME", "NseStock"),
            user=os.getenv("DB_USER", "postgres"),
            password=os.getenv("DB_PASSWORD", "root")
        )
        create_auth_tables()
        create_news_tables()
        create_portfolio_table()
        create_strategies_table()
    except Exception as e:
        print(f"[DB] Failed to initialize connection pool: {e}")

def get_db():
    """Get a database connection from the pool"""
    global connection_pool
    if connection_pool is None:
        init_db_pool()
    return connection_pool.getconn()

def return_db(conn):
    """Return a database connection to the pool"""
    global connection_pool
    if connection_pool:
        connection_pool.putconn(conn)

def create_auth_tables():
    """Create authentication-related tables"""
    conn = get_db()
    try:
        cur = conn.cursor()

        # Create users table — minimal fields only
        cur.execute("""
            CREATE TABLE IF NOT EXISTS users (
                user_id SERIAL PRIMARY KEY,
                full_name VARCHAR(100) NOT NULL,
                email VARCHAR(150) UNIQUE NOT NULL,
                password_hash TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """)

        # Create indexes
        cur.execute("CREATE INDEX IF NOT EXISTS idx_users_email ON users(email)")
        cur.execute("CREATE INDEX IF NOT EXISTS idx_users_fullname ON users(full_name)")

        conn.commit()
        cur.close()
        return_db(conn)
    except Exception as e:
        print(f"[DB] Failed to update auth tables: {e}")
        try:
            cur.close()
            return_db(conn)
        except:
            pass

def create_news_tables():
    """Create news-related tables"""
    conn = get_db()
    try:
        cur = conn.cursor()
        
        # Create news_articles table
        cur.execute("""
            CREATE TABLE IF NOT EXISTS news_articles (
                id SERIAL PRIMARY KEY,
                title TEXT NOT NULL,
                summary TEXT,
                url TEXT UNIQUE NOT NULL,
                source TEXT DEFAULT 'Moneycontrol',
                published_date TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """)
        
        # Create stock_news table for symbol-news mapping
        cur.execute("""
            CREATE TABLE IF NOT EXISTS stock_news (
                id SERIAL PRIMARY KEY,
                symbol TEXT NOT NULL,
                news_id INTEGER NOT NULL,
                relevance_score REAL DEFAULT 1.0,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (news_id) REFERENCES news_articles (id),
                UNIQUE(symbol, news_id)
            )
        """)
        
        # Create indexes for better performance
        cur.execute("CREATE INDEX IF NOT EXISTS idx_news_articles_created_at ON news_articles(created_at)")
        cur.execute("CREATE INDEX IF NOT EXISTS idx_news_articles_source ON news_articles(source)")
        cur.execute("CREATE INDEX IF NOT EXISTS idx_stock_news_symbol ON stock_news(symbol)")
        cur.execute("CREATE INDEX IF NOT EXISTS idx_stock_news_relevance ON stock_news(relevance_score)")
        
        conn.commit()
        cur.close()
        return_db(conn)
    except Exception as e:
        print(f"[DB] Failed to create news tables: {e}")
        try:
            cur.close()
            return_db(conn)
        except:
            pass

def create_portfolio_table():
    """Create portfolio_trades table for user trade tracking"""
    conn = get_db()
    try:
        cur = conn.cursor()
        cur.execute("""
            CREATE TABLE IF NOT EXISTS portfolio_trades (
                trade_id   SERIAL PRIMARY KEY,
                user_id    INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
                symbol     TEXT NOT NULL,
                indicator  TEXT NOT NULL,
                buy_date   DATE NOT NULL DEFAULT CURRENT_DATE,
                buy_price  NUMERIC(12,2),
                target_pct NUMERIC(6,2),
                                holding_days INTEGER,
                status     INTEGER NOT NULL DEFAULT 3,
                is_active  SMALLINT NOT NULL DEFAULT 1,
                notes      TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """)
        cur.execute("CREATE INDEX IF NOT EXISTS idx_portfolio_user ON portfolio_trades(user_id)")
        cur.execute("CREATE INDEX IF NOT EXISTS idx_portfolio_symbol ON portfolio_trades(symbol)")
        conn.commit()
        cur.close()
        return_db(conn)
    except Exception as e:
        print(f"[DB] Failed to create portfolio table: {e}")
        try:
            cur.close()
            return_db(conn)
        except:
            pass


def create_strategies_table():
    """Create user_strategies table for saving stock analysis presets"""
    conn = get_db()
    try:
        cur = conn.cursor()
        cur.execute("""
            CREATE TABLE IF NOT EXISTS user_strategies (
                strategy_id      SERIAL PRIMARY KEY,
                user_id          INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
                name             TEXT NOT NULL,
                target_pct       NUMERIC(6,2)  DEFAULT 5.0,
                holding_days     INTEGER       DEFAULT 20,
                indicator_filter TEXT          DEFAULT 'ALL',
                sort_hits        TEXT          DEFAULT 'High -> Low',
                min_success_pct  NUMERIC(5,2)  DEFAULT 80.0,
                from_date        DATE,
                to_date          DATE,
                price_min        NUMERIC(12,2),
                price_max        NUMERIC(12,2),
                budget           NUMERIC(14,2),
                created_at       TIMESTAMP     DEFAULT CURRENT_TIMESTAMP,
                updated_at       TIMESTAMP     DEFAULT CURRENT_TIMESTAMP
            )
        """)
        cur.execute("CREATE INDEX IF NOT EXISTS idx_strategies_user ON user_strategies(user_id)")
        cur.execute("CREATE INDEX IF NOT EXISTS idx_strategies_name ON user_strategies(user_id, name)")
        # Drop columns that are no longer needed
        drop_cols = [
            'sort_success', 'total_trades', 'open_trades', 'pending_trades', 'target_hit',
            'sold_trades', 'not_traded', 'total_invested', 'realised_pnl_pct',
            'status', 'last_executed_at', 'execution_count', 'trade_ids'
        ]
        for col in drop_cols:
            try:
                cur.execute(f"ALTER TABLE user_strategies DROP COLUMN IF EXISTS {col}")
                conn.commit()
            except Exception:
                conn.rollback()
        # Add budget column if missing — no default, user must enter it
        try:
            cur.execute("ALTER TABLE user_strategies ADD COLUMN IF NOT EXISTS budget NUMERIC(14,2)")
            conn.commit()
        except Exception:
            conn.rollback()
        # Add daily_per_company column if missing
        try:
            cur.execute("ALTER TABLE user_strategies ADD COLUMN IF NOT EXISTS daily_per_company NUMERIC(14,2)")
            conn.commit()
        except Exception:
            conn.rollback()
        for col, typ in [
            ('price_range', "TEXT DEFAULT 'all'"),
            ('min_indicator_count', 'INTEGER DEFAULT 0'),
            ('best_indicator_only', 'BOOLEAN DEFAULT FALSE'),
            ('exclude_sell_signal', 'BOOLEAN DEFAULT FALSE'),
        ]:
            try:
                cur.execute(f"ALTER TABLE user_strategies ADD COLUMN IF NOT EXISTS {col} {typ}")
                conn.commit()
            except Exception:
                conn.rollback()
        conn.commit()
        cur.close()
        return_db(conn)
    except Exception as e:
        print(f"[DB] Failed to create strategies table: {e}")
        try:
            conn.rollback()
            cur.close()
            return_db(conn)
        except:
            pass

# Initialize on import
init_db_pool()