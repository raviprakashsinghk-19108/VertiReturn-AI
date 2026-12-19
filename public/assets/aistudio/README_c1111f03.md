# AI-Powered Smart Returns & Refund Management Platform (VeriReturn AI)

A full-stack, multi-role, multi-agent e-commerce returns, refund governance, and fraud prevention MVP.

## Quick Start (Docker Compose — Recommended)

1. Copy the environment template:
   ```bash
   cp .env.example .env
   ```
   *(Optional)* Set `LLM_PROVIDER=openai` (or `anthropic` / `gemini`) and provide the corresponding API key in `.env`. Without external keys, the platform runs using its clearly labelled `development_adapter` (`mock`) mode.

2. Start PostgreSQL, FastAPI Backend (with Alembic migrations + 10 DEMO scenarios seeded), and React Frontend:
   ```bash
   docker compose up --build
   ```

3. Access the services:
   - **Frontend UI**: http://localhost:5173
   - **FastAPI Swagger Docs**: http://localhost:8000/docs
   - **Health Check**: http://localhost:8000/health

## Local Development (Without Docker)

### Backend (Python 3.11+ & PostgreSQL)
```bash
cd backend
python -m venv .venv
source .venv/bin/activate  # On Windows: .venv\Scripts\activate
pip install -r requirements.txt
alembic upgrade head
python -m app.database.seed
uvicorn app.main:app --reload --port 8000
```

### Run Backend Test Suite
```bash
cd backend
pytest -v
```

### Frontend (Node.js 20+)
```bash
cd frontend
npm install
npm run dev
```

## Seeded DEMO Accounts (Synthetic Data)
- **Customer / Buyer**: `customer@smartreturns.demo` / `DemoPass123!`
- **Seller / Retailer**: `seller@smartreturns.demo` / `DemoPass123!`
- **Return Staff**: `staff@smartreturns.demo` / `DemoPass123!`
- **Product Inspector**: `inspector@smartreturns.demo` / `DemoPass123!`
- **Delivery Partner**: `delivery@smartreturns.demo` / `DemoPass123!`
- **Risk Manager**: `risk@smartreturns.demo` / `DemoPass123!`
- **Super Admin**: `admin@smartreturns.demo` / `ChangeMeAdmin123!` (configured via `.env` bootstrap)
