"""Authentication utilities for user management"""
import os
from datetime import datetime, timedelta
from typing import Optional

from fastapi import HTTPException, status, Depends, Request
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
import jwt
from jwt.exceptions import InvalidTokenError
from passlib.context import CryptContext
from dotenv import load_dotenv

load_dotenv()

SECRET_KEY = os.getenv("SECRET_KEY", "change-this-secret")
ALGORITHM = os.getenv("ALGORITHM", "HS256")
ACCESS_TOKEN_EXPIRE_MINUTES = int(os.getenv("ACCESS_TOKEN_EXPIRE_MINUTES", 525600))

from app.database import get_db, return_db

pwd_context = CryptContext(schemes=["pbkdf2_sha256"], deprecated="auto")
security = HTTPBearer()


def verify_password(plain: str, hashed: str) -> bool:
    try:
        return pwd_context.verify(plain, hashed)
    except Exception:
        try:
            import hashlib
            return hashlib.sha256(plain.encode()).hexdigest() == hashed
        except Exception:
            return False


def get_password_hash(password: str) -> str:
    try:
        return pwd_context.hash(password)
    except Exception:
        import hashlib
        return hashlib.sha256(password.encode()).hexdigest()


def create_access_token(data: dict, expires_delta: Optional[timedelta] = None) -> str:
    to_encode = data.copy()
    expire = datetime.utcnow() + (expires_delta or timedelta(days=365))
    to_encode.update({"exp": expire})
    return jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)


def verify_token(token: str) -> Optional[dict]:
    try:
        return jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
    except InvalidTokenError:
        return None


def create_user(username: str, email: str, password: str) -> bool:
    conn = get_db()
    try:
        cur = conn.cursor()
        cur.execute("SELECT user_id FROM users WHERE full_name=%s OR email=%s", (username.strip(), email.strip()))
        if cur.fetchone():
            cur.close(); return_db(conn); return False
        hashed = get_password_hash(password)
        cur.execute(
            "INSERT INTO users (full_name, email, password_hash, created_at) VALUES (%s,%s,%s,%s)",
            (username.strip(), email.strip(), hashed, datetime.utcnow())
        )
        conn.commit(); cur.close(); return_db(conn); return True
    except Exception as e:
        print(f"[AUTH] create_user error: {e}")
        try: cur.close(); return_db(conn)
        except Exception: pass
        return False


def authenticate_user(email: str, password: str) -> Optional[dict]:
    conn = get_db()
    try:
        cur = conn.cursor()
        cur.execute(
            "SELECT user_id, full_name, email, password_hash FROM users WHERE email=%s",
            (email.strip(),)
        )
        user = cur.fetchone(); cur.close(); return_db(conn)
        if user and verify_password(password, user[3]):
            return {"user_id": user[0], "name": user[1], "email": user[2]}
        return None
    except Exception as e:
        print(f"[AUTH] authenticate_user error: {e}")
        try: cur.close(); return_db(conn)
        except Exception: pass
        return None


def get_current_user(request: Request) -> dict:
    exc = HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Could not validate credentials",
                        headers={"WWW-Authenticate": "Bearer"})
    try:
        # Check Authorization header first
        auth = request.headers.get("Authorization")
        token = auth.split(" ")[1] if auth and auth.startswith("Bearer ") else request.cookies.get("access_token")
        
        if not token:
            raise exc
            
        payload = verify_token(token)
        if not payload:
            raise exc
            
        email: str = payload.get("sub")
        if not email:
            raise exc
            
        conn = get_db(); cur = conn.cursor()
        cur.execute("SELECT user_id, full_name, email FROM users WHERE email=%s", (email,))
        user = cur.fetchone(); cur.close(); return_db(conn)
        
        if not user:
            raise exc
            
        return {"user_id": user[0], "name": user[1], "email": user[2]}
    except HTTPException:
        raise
    except Exception as e:
        print(f"[AUTH] get_current_user error: {e}")
        raise exc


def get_optional_user(request: Request) -> Optional[dict]:
    try:
        auth = request.headers.get("Authorization")
        token = auth.split(" ")[1] if auth and auth.startswith("Bearer ") else request.cookies.get("access_token")
        if not token: return None
        payload = verify_token(token)
        if not payload: return None
        email = payload.get("sub")
        if not email: return None
        conn = get_db(); cur = conn.cursor()
        cur.execute("SELECT user_id, full_name, email FROM users WHERE email=%s", (email,))
        user = cur.fetchone(); cur.close(); return_db(conn)
        if user:
            return {"user_id": user[0], "name": user[1], "email": user[2]}
        return None
    except Exception as e:
        print(f"[AUTH] get_optional_user error: {e}"); return None
