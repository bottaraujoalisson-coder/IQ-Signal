"""
Unit & contract tests for Flask `server.py` (pure Python unittest).
Verifies all 14 HTTP routes, iqoptionapi==7.1.1 guards (no set_max_reconnect),
forced PRACTICE mode, multi-asset 350->310 candle buffers, isolated asset_errors,
instantaneous GET /api/status, and native gzip compression (>= 1024 bytes).
"""

from __future__ import annotations

import gzip
import json
import time
import types
import unittest
from unittest.mock import patch

import server


class FakeIQOption711:
    """Simulates iqoptionapi==7.1.1 (intentionally has NO set_max_reconnect method)."""

    def __init__(self, email: str, password: str) -> None:
        self.email = email
        self.password = password
        self.balance_mode = "REAL"  # verify /api/connect always forces PRACTICE
        self.streams_started: list[tuple[str, int, int]] = []
        self.streams_stopped: list[tuple[str, int]] = []
        self.opcodes_updated = False
        self.digital_calls: list[tuple[str, float, str, int]] = []
        self.binary_calls: list[tuple[float, str, str, int]] = []
        self.fail_digital = False
        self.fail_binary = False

    def connect(self) -> tuple[bool, Optional[str]]:  # type: ignore[name-defined]
        if "2fa" in self.email.lower():
            return False, "2FA"
        if self.password == "wrong":
            return False, "Invalid credentials"
        return True, None

    def connect_2fa(self, code: str) -> tuple[bool, Optional[str]]:  # type: ignore[name-defined]
        if code == "123456":
            return True, None
        return False, "Invalid 2FA code"

    def change_balance(self, mode: str) -> None:
        self.balance_mode = mode

    def get_balance(self) -> float:
        return 2739.64 if self.balance_mode == "PRACTICE" else 512.80

    def update_ACTIVES_OPCODE(self) -> None:
        self.opcodes_updated = True

    def get_candles(self, asset: str, tf: int, count: int, endtime: float) -> list[dict]:
        if asset == "ATIVO-FECHADO":
            return []
        now_aligned = (int(time.time()) // tf) * tf
        base_price = 1.055 if asset == "EURUSD-OTC" else 1.275
        candles = []
        start_from = now_aligned - (count - 1) * tf
        for i in range(count):
            c_from = start_from + i * tf
            c_to = c_from + tf
            o = round(base_price + (i % 7) * 0.0001, 5)
            c = round(o + 0.00015, 5)
            candles.append(
                {
                    "from": c_from,
                    "to": c_to,
                    "open": o,
                    "close": c,
                    "min": round(o - 0.0001, 5),
                    "max": round(c + 0.0002, 5),
                    "volume": 12.0 + i,
                }
            )
        return candles

    def start_candles_stream(self, asset: str, tf: int, maxdict: int) -> None:
        self.streams_started.append((asset, tf, maxdict))

    def get_realtime_candles(self, asset: str, tf: int) -> dict[int, dict]:
        now_aligned = (int(time.time()) // tf) * tf
        base_price = 1.0562 if asset == "EURUSD-OTC" else 1.2764
        return {
            now_aligned: {
                "from": now_aligned,
                "to": now_aligned + tf,
                "open": base_price,
                "close": round(base_price + 0.0002, 5),
                "min": round(base_price - 0.0001, 5),
                "max": round(base_price + 0.0003, 5),
                "volume": 25.0,
            }
        }

    def stop_candles_stream(self, asset: str, tf: int) -> None:
        self.streams_stopped.append((asset, tf))

    def buy_digital_spot_v2(self, asset: str, amount: float, action: str, duration: int):
        self.digital_calls.append((asset, amount, action, duration))
        if self.fail_digital:
            return False, "asset_closed_digital"
        return True, f"DIG-{len(self.digital_calls)}"

    def buy(self, amount: float, asset: str, action: str, duration: int):
        self.binary_calls.append((amount, asset, action, duration))
        if self.fail_binary:
            return False, "asset_closed_binary"
        return True, f"BIN-{len(self.binary_calls)}"

    def close(self) -> None:
        pass


class ServerContractTestCase(unittest.TestCase):
    def setUp(self) -> None:
        server._stop_current_monitor_thread()
        fake_constants = types.SimpleNamespace(
            ACTIVES={
                "EURUSD-OTC": 76,
                "GBPUSD-OTC": 81,
                "USDJPY-OTC": 85,
                "ATIVO-FECHADO": 999,
            }
        )
        self.iq_patch = patch.object(server, "IQ_Option", FakeIQOption711)
        self.const_patch = patch.object(server, "iq_constants", fake_constants)
        self.delay_patch = patch.object(server, "STREAM_INIT_DELAY_SEC", 0.01)
        self.iq_patch.start()
        self.const_patch.start()
        self.delay_patch.start()
        self.client = server.app.test_client()

    def tearDown(self) -> None:
        self.client.post("/api/disconnect")
        self.delay_patch.stop()
        self.const_patch.stop()
        self.iq_patch.stop()

    def test_health_endpoints(self) -> None:
        for path in ("/", "/health"):
            res = self.client.get(path)
            self.assertEqual(res.status_code, 200)
            data = res.get_json()
            self.assertEqual(
                data,
                {"ok": True, "service": "IQ Signal Monitor Backend", "max_assets": 20},
            )

    def test_connect_forces_practice_and_supports_2fa_and_account_mode_switch(self) -> None:
        # 1. 2FA challenge flow
        r_2fa = self.client.post(
            "/api/connect",
            json={"email": "user2fa@example.com", "password": "secret"},
        )
        self.assertEqual(r_2fa.status_code, 200)
        self.assertEqual(
            r_2fa.get_json(),
            {
                "connected": False,
                "requires_2fa": True,
                "message": "Codigo 2FA enviado por SMS.",
            },
        )

        # Complete 2FA
        r_2fa_ok = self.client.post(
            "/api/connect",
            json={
                "email": "user2fa@example.com",
                "password": "secret",
                "two_fa_code": "123456",
                "bot_token": "111:AAA",
                "chat_id": "999888",
            },
        )
        self.assertEqual(r_2fa_ok.status_code, 200)
        body = r_2fa_ok.get_json()
        self.assertTrue(body["connected"])
        self.assertEqual(body["mode"], "PRACTICE")
        self.assertEqual(body["balance"], 2739.64)

        # Account balance
        bal = self.client.get("/api/account/balance").get_json()
        self.assertEqual(bal["mode"], "PRACTICE")
        self.assertEqual(bal["balance"], 2739.64)

        # Explicit switch to REAL
        sw = self.client.post("/api/account/mode", json={"mode": "REAL"}).get_json()
        self.assertEqual(sw, {"ok": True, "mode": "REAL", "balance": 512.80})

        # Assets list
        assets = self.client.get("/api/assets").get_json()
        self.assertIn("EURUSD-OTC", assets["assets"])
        self.assertIn("GBPUSD-OTC", assets["assets"])

    def test_multi_asset_monitor_310_candles_focus_error_isolation_and_gzip(self) -> None:
        self.client.post(
            "/api/connect",
            json={"email": "trader@example.com", "password": "secret"},
        )

        start_res = self.client.post(
            "/api/monitor/start",
            json={
                "assets": ["EURUSD-OTC", "GBPUSD-OTC", "ATIVO-FECHADO", "INEXISTENTE-XYZ"],
                "focused_asset": "EURUSD-OTC",
                "timeframe": 60,
                "strategy": "score_pro_v5",
                "auto_trade": False,
            },
        )
        self.assertEqual(start_res.status_code, 200)
        start_json = start_res.get_json()
        self.assertTrue(start_json["ok"])
        self.assertEqual(start_json["asset"], "EURUSD-OTC")

        # Wait briefly for daemon initialization of streams & 350 candles
        deadline = time.time() + 2.0
        status_data = None
        raw_compressed = b""
        content_encoding = ""
        while time.time() < deadline:
            resp = self.client.get(
                "/api/status",
                headers={"Accept-Encoding": "gzip"},
            )
            content_encoding = resp.headers.get("Content-Encoding", "")
            raw_compressed = resp.get_data()
            raw_bytes = (
                gzip.decompress(raw_compressed)
                if content_encoding == "gzip"
                else raw_compressed
            )
            status_data = json.loads(raw_bytes.decode("utf-8"))
            if (
                len(status_data["candles_by_asset"].get("EURUSD-OTC", [])) == 310
                and len(status_data["candles_by_asset"].get("GBPUSD-OTC", [])) == 310
                and "ATIVO-FECHADO" in status_data["asset_errors"]
                and "INEXISTENTE-XYZ" in status_data["asset_errors"]
            ):
                break
            time.sleep(0.05)

        assert status_data is not None
        # Verify gzip compression kicked in (>= 1024 bytes JSON compressed significantly)
        self.assertEqual(content_encoding, "gzip")
        self.assertLess(len(raw_compressed), 15000)

        # Verify 310 candles per valid asset and strict isolation of errors
        self.assertEqual(status_data["asset"], "EURUSD-OTC")
        self.assertEqual(len(status_data["candles"]), 310)
        self.assertEqual(len(status_data["candles_by_asset"]["EURUSD-OTC"]), 310)
        self.assertEqual(len(status_data["candles_by_asset"]["GBPUSD-OTC"]), 310)
        self.assertNotIn("ATIVO-FECHADO", status_data["candles_by_asset"])
        self.assertIn("ATIVO-FECHADO", status_data["asset_errors"])
        self.assertIn("INEXISTENTE-XYZ", status_data["asset_errors"])

        # Verify candle schema keys
        sample_candle = status_data["last_candle_by_asset"]["EURUSD-OTC"]
        for key in ("time", "from", "to", "open", "high", "low", "close", "volume"):
            self.assertIn(key, sample_candle)

        # Switch focus without interrupting streams via POST /api/monitor/focus
        focus_res = self.client.post("/api/monitor/focus", json={"asset": "GBPUSD-OTC"})
        self.assertEqual(focus_res.get_json(), {"ok": True, "asset": "GBPUSD-OTC"})

        after_focus = self.client.get("/api/status").get_json()
        self.assertEqual(after_focus["asset"], "GBPUSD-OTC")
        self.assertEqual(
            after_focus["last_candle"]["close"],
            after_focus["last_candle_by_asset"]["GBPUSD-OTC"]["close"],
        )

        # GET /api/candles with and without ?asset (up to 350 stored in memory)
        c_single = self.client.get("/api/candles?asset=EURUSD-OTC&limit=350").get_json()
        self.assertEqual(c_single["asset"], "EURUSD-OTC")
        self.assertEqual(len(c_single["candles"]), 350)

        c_all = self.client.get("/api/candles?limit=310").get_json()
        self.assertEqual(c_all["asset"], "GBPUSD-OTC")
        self.assertIn("EURUSD-OTC", c_all["candles_by_asset"])
        self.assertIn("GBPUSD-OTC", c_all["candles_by_asset"])

        # GET /api/signals
        sigs = self.client.get("/api/signals").get_json()
        self.assertIn("signals", sigs)

        # Stop & Disconnect
        stop_json = self.client.post("/api/monitor/stop").get_json()
        self.assertEqual(stop_json, {"ok": True, "message": "Monitoramento pausado."})

        disc_json = self.client.post("/api/disconnect").get_json()
        self.assertEqual(disc_json, {"connected": False, "message": "Desconectado."})

    def test_telegram_detect_and_test_routes(self) -> None:
        with patch("server.requests.get") as mock_get, patch(
            "server.requests.post"
        ) as mock_post:
            mock_get.return_value.ok = True
            mock_get.return_value.content = b"{}"
            mock_get.return_value.json.return_value = {
                "ok": True,
                "result": [
                    {
                        "message": {
                            "chat": {
                                "id": 777888999,
                                "first_name": "Alisson",
                                "type": "private",
                            }
                        }
                    }
                ],
            }
            det = self.client.post(
                "/api/telegram/detect-chat",
                json={"bot_token": "12345:ABCDEF"},
            ).get_json()
            self.assertTrue(det["ok"])
            self.assertEqual(det["chat_id"], "777888999")
            self.assertEqual(len(det["chats"]), 1)

            mock_post.return_value.ok = True
            mock_post.return_value.content = b"{}"
            mock_post.return_value.json.return_value = {"ok": True}
            tst = self.client.post(
                "/api/telegram/test",
                json={"bot_token": "12345:ABCDEF", "chat_id": "777888999"},
            ).get_json()
            self.assertEqual(
                tst,
                {"ok": True, "message": "Mensagem de teste enviada ao Telegram!"},
            )

    def test_no_pre_close_constant_and_quadcode_strategy_skips_legacy_score_pro(self) -> None:
        self.assertFalse(hasattr(server, "PRE_CLOSE_TRIGGER_SEC"))
        self.client.post(
            "/api/connect",
            json={"email": "trader@example.com", "password": "secret"},
        )
        res = self.client.post(
            "/api/monitor/start",
            json={
                "assets": ["EURUSD-OTC", "GBPUSD-OTC"],
                "focused_asset": "EURUSD-OTC",
                "timeframe": 300,
                "strategy": "quadcode_script",
                "auto_trade": True,
                "market_type": "digital",
                "amount": 5.0,
            },
        )
        self.assertEqual(res.status_code, 200)
        self.assertEqual(server.state["strategy"], "quadcode_script")
        time.sleep(0.15)
        # Backend must NOT generate legacy score_pro_v5 signals when quadcode_script is active
        sigs = self.client.get("/api/signals").get_json()["signals"]
        self.assertEqual(len(sigs), 0)

    def test_trade_execute_opens_orders_lowercase_with_fallback_across_multi_assets_practice_and_real(self) -> None:
        self.client.post(
            "/api/connect",
            json={
                "email": "trader@example.com",
                "password": "secret",
                "bot_token": "111:AAA",
                "chat_id": "999888",
            },
        )
        self.client.post(
            "/api/monitor/start",
            json={
                "assets": ["EURUSD-OTC", "GBPUSD-OTC"],
                "focused_asset": "EURUSD-OTC",
                "timeframe": 300,
                "strategy": "quadcode_script",
                "auto_trade": True,
                "market_type": "digital",
                "amount": 10.0,
                "expiration": 5,
            },
        )

        api_inst = server.state["api"]
        assert api_inst is not None

        with patch("server.send_telegram_html", return_value=(True, "")) as mock_tg, patch(
            "server._resolve_signal_outcome_daemon"
        ):
            # 1. Digital CALL on Asset 1 (PRACTICE) -> must pass lowercase "call"
            r1 = self.client.post(
                "/api/trade/execute",
                json={
                    "asset": "EURUSD-OTC",
                    "direction": "CALL",
                    "timeframe": 300,
                    "expiration": 5,
                    "price": 1.0842,
                    "entry_candle_to": 1700001300,
                    "source": "CONFLUENCIA V3",
                    "auto_trade": True,
                    "market_type": "digital",
                    "amount": 10.0,
                    "conditions_summary": ["EMA 21 > EMA 50", "RSI OK"],
                },
            ).get_json()
            self.assertTrue(r1["ok"])
            self.assertTrue(r1["order_executed"])
            self.assertTrue(r1["telegram_sent"])
            self.assertEqual(r1["market_type"], "digital")
            self.assertEqual(r1["account_mode"], "PRACTICE")
            self.assertEqual(api_inst.digital_calls[-1], ("EURUSD-OTC", 10.0, "call", 5))
            self.assertEqual(mock_tg.call_count, 1)

            # 2. Duplicate closed-candle signal must be deduplicated (never double-open!)
            r_dup = self.client.post(
                "/api/trade/execute",
                json={
                    "asset": "EURUSD-OTC",
                    "direction": "CALL",
                    "timeframe": 300,
                    "expiration": 5,
                    "price": 1.0842,
                    "entry_candle_to": 1700001300,
                    "source": "CONFLUENCIA V3",
                    "auto_trade": True,
                    "market_type": "digital",
                    "amount": 10.0,
                },
            ).get_json()
            self.assertTrue(r_dup["duplicate"])
            self.assertEqual(len(api_inst.digital_calls), 1)

            # 3. Switch to REAL & fail digital -> must fallback cleanly to binary with lowercase "put" on Asset 2
            self.client.post("/api/account/mode", json={"mode": "REAL"})
            api_inst.fail_digital = True
            r2 = self.client.post(
                "/api/trade/execute",
                json={
                    "asset": "GBPUSD-OTC",
                    "direction": "PUT",
                    "timeframe": 300,
                    "expiration": 5,
                    "price": 1.2755,
                    "entry_candle_to": 1700001600,
                    "source": "CONFLUENCIA V4 AUTO",
                    "auto_trade": True,
                    "market_type": "digital",
                    "amount": 15.0,
                },
            ).get_json()
            self.assertTrue(r2["ok"])
            self.assertTrue(r2["order_executed"])
            self.assertTrue(r2["telegram_sent"])
            self.assertEqual(r2["market_type"], "binary")
            self.assertEqual(r2["account_mode"], "REAL")
            self.assertEqual(api_inst.binary_calls[-1], (15.0, "GBPUSD-OTC", "put", 5))

            # 4. Both digital & binary fail on XRPUSD -> NEVER 500, returns order_error, STILL sends Telegram!
            api_inst.fail_binary = True
            r3_resp = self.client.post(
                "/api/trade/execute",
                json={
                    "asset": "XRPUSD",
                    "direction": "PUT",
                    "timeframe": 60,
                    "expiration": 1,
                    "price": 0.76585,
                    "entry_candle_to": 1700001900,
                    "source": "CONFLUENCIA V4 AUTO",
                    "auto_trade": True,
                    "market_type": "digital",
                    "amount": 2.0,
                    "telegram_token": "222:BBB",
                    "telegram_chat_id": "8848171479",
                },
            )
            self.assertEqual(r3_resp.status_code, 200)
            r3 = r3_resp.get_json()
            self.assertTrue(r3["ok"])
            self.assertFalse(r3["order_executed"])
            self.assertTrue(r3["telegram_sent"])
            self.assertIn("asset_closed_digital", r3["order_error"])
            self.assertIn("asset_closed_binary", r3["order_error"])
            self.assertEqual(server.state["telegram_chat_id"], "8848171479")

            # 5. Somente Sinal (auto_trade=False) -> skips order placement, still sends Telegram
            before_bin = len(api_inst.binary_calls)
            r4 = self.client.post(
                "/api/trade/execute",
                json={
                    "asset": "XRPUSD",
                    "direction": "CALL",
                    "timeframe": 60,
                    "expiration": 1,
                    "price": 0.76610,
                    "entry_candle_to": 1700001960,
                    "source": "CONFLUENCIA V4 AUTO",
                    "auto_trade": False,
                },
            ).get_json()
            self.assertTrue(r4["ok"])
            self.assertFalse(r4["order_executed"])
            self.assertTrue(r4["telegram_sent"])
            self.assertEqual(len(api_inst.binary_calls), before_bin)

    def test_valid_order_id_validator_rejects_broker_error_strings(self) -> None:
        self.assertTrue(server._is_valid_order_id(123456789))
        self.assertTrue(server._is_valid_order_id("987654321"))
        self.assertTrue(server._is_valid_order_id("DIG-1"))
        self.assertFalse(server._is_valid_order_id(None))
        self.assertFalse(server._is_valid_order_id(False))
        self.assertFalse(server._is_valid_order_id(True))
        self.assertFalse(server._is_valid_order_id(0))
        self.assertFalse(server._is_valid_order_id("0"))
        self.assertFalse(server._is_valid_order_id("Active is closed"))
        self.assertFalse(server._is_valid_order_id({"message": "error"}))

    def test_binary_op_discovery_digital_utc_and_strike_list_fallback(self) -> None:
        now_ts = int(time.time())

        # 1. Binary discovers open GBPNZD-op (1912) from background cache without blocking
        #    WebSocket during execute_iq_order, and NEVER overwrites ACTIVES["GBPNZD"].
        fake_const = types.SimpleNamespace(ACTIVES={"GBPNZD": 103, "GBPNZD-OTC": 1999})
        with patch.object(server, "iq_constants", fake_const):
            class OpBinaryApi:
                def __init__(self):
                    self.init_calls = 0

                def check_connect(self):
                    return True

                def get_all_init_v2(self):
                    self.init_calls += 1
                    return {
                        "turbo": {
                            "actives": {
                                "103": {
                                    "id": 103,
                                    "name": "front.GBPNZD",
                                    "enabled": True,
                                    "is_suspended": True,
                                    "schedule": [[now_ts - 600, now_ts + 3600]],
                                },
                                "1912": {
                                    "id": 1912,
                                    "name": "front.GBPNZD-op",
                                    "enabled": True,
                                    "is_suspended": False,
                                    "schedule": [[now_ts - 600, now_ts + 3600]],
                                },
                                "1999": {
                                    "id": 1999,
                                    "name": "front.GBPNZD-OTC",
                                    "enabled": True,
                                    "is_suspended": False,
                                    "schedule": [[now_ts - 600, now_ts + 3600]],
                                },
                            }
                        },
                        "binary": {"actives": {}},
                    }

                def buy(self, amount, active, action, exp):
                    if active == "GBPNZD-op" and fake_const.ACTIVES.get("GBPNZD-op") == 1912:
                        return True, 987654321
                    return False, "Cannot purchase an option (the asset is not available at the moment)."

            op_api = OpBinaryApi()
            server._refresh_open_instruments_cache(op_api, force=True)
            self.assertEqual(op_api.init_calls, 1)

            ok, oid, mkt, err = server.execute_iq_order(
                op_api, "GBPNZD", 2.0, "PUT", 1, "binary", "PRACTICE"
            )
            self.assertTrue(ok, err)
            self.assertEqual(oid, "987654321")
            self.assertEqual(mkt, "binary")
            self.assertEqual(op_api.init_calls, 1)  # zero extra WS calls during order!
            self.assertEqual(fake_const.ACTIVES["GBPNZD"], 103)
            self.assertEqual(fake_const.ACTIVES["GBPNZD-op"], 1912)

            # 2. Pure-UTC Digital Spot v2 bypasses iqoptionapi==7.1.1 local-TZ invalid instrument bug
            with server.state_lock:
                server.state["open_instruments_cache"] = {
                    "updated_at": 0.0,
                    "turbo": {},
                    "binary": {},
                    "digital": {},
                }

            class InnerWsApi:
                def __init__(self):
                    self.timesync = types.SimpleNamespace(server_timestamp=1700000105)
                    self.digital_option_placed_id = None
                    self.placed_calls: list[tuple[str, int, float]] = []

                def place_digital_option_v2(self, inst_id: str, asset_id: int, amount: float):
                    self.placed_calls.append((inst_id, asset_id, amount))
                    self.digital_option_placed_id = 555666777

            class UtcDigitalApi:
                def __init__(self):
                    self.api = InnerWsApi()

                def check_connect(self):
                    return True

                def buy(self, amount, active, action, exp):
                    return False, "Cannot purchase an option (the asset is not available at the moment)."

                def buy_digital_spot_v2(self, active, amount, action, exp):
                    return False, {"code": "error_place_digital_order", "message": "invalid instrument"}

            utc_api = UtcDigitalApi()
            ok2, oid2, mkt2, err2 = server.execute_iq_order(
                utc_api, "GBPNZD", 2.0, "PUT", 5, "binary", "PRACTICE"
            )
            self.assertTrue(ok2, err2)
            self.assertEqual(oid2, "555666777")
            self.assertEqual(mkt2, "digital")
            self.assertEqual(len(utc_api.api.placed_calls), 1)
            sent_inst, sent_aid, sent_amt = utc_api.api.placed_calls[0]
            self.assertTrue(sent_inst.startswith("do103A") and sent_inst.endswith("00T5MPSPT"))
            self.assertEqual(sent_aid, 103)
            self.assertEqual(sent_amt, 2.0)

            # 3. Strike-list Digital fallback when v2 returns invalid instrument & no inner place_v2
            class StrikeListApi:
                def __init__(self):
                    self.unsubscribed = False
                    self.bought_inst = ""

                def check_connect(self):
                    return True

                def buy(self, amount, active, action, exp):
                    return False, "Cannot purchase an option (the asset is not available at the moment)."

                def buy_digital_spot_v2(self, active, amount, action, exp):
                    return False, {"code": "error_place_digital_order", "message": "invalid instrument"}

                def subscribe_strike_list(self, active, exp):
                    pass

                def get_realtime_strike_list(self, active, exp):
                    return {
                        "2.37300": {"call": "do103AC1", "put": "do103AP1"},
                        "2.37360": {"call": "do103AC2", "put": "do103A20261223D133500T5MP237360"},
                        "2.37420": {"call": "do103AC3", "put": "do103AP3"},
                    }

                def buy_digital(self, amount, inst_id):
                    self.bought_inst = inst_id
                    return True, 888999000

                def unsubscribe_strike_list(self, active, exp):
                    self.unsubscribed = True

            sl_api = StrikeListApi()
            ok3, oid3, mkt3, err3 = server.execute_iq_order(
                sl_api, "GBPNZD", 2.0, "PUT", 5, "binary", "PRACTICE"
            )
            self.assertTrue(ok3, err3)
            self.assertEqual(oid3, "888999000")
            self.assertEqual(mkt3, "digital")
            self.assertEqual(sl_api.bought_inst, "do103A20261223D133500T5MP237360")
            self.assertTrue(sl_api.unsubscribed)

            # 4. NEVER retries or fires duplicate orders on timeout
            class SlowBinaryApi:
                def __init__(self):
                    self.buy_calls: list[str] = []
                    self.digital_calls: list[str] = []

                def check_connect(self):
                    return True

                def buy(self, amount, active, action, exp):
                    self.buy_calls.append(active)
                    time.sleep(0.6)
                    return True, 111

                def buy_digital_spot_v2(self, active, amount, action, exp):
                    self.digital_calls.append(active)
                    return True, 222

            slow_api = SlowBinaryApi()
            with patch.object(server, "ORDER_ATTEMPT_TIMEOUT_SEC", 0.2):
                ok_to, oid_to, _, err_to = server.execute_iq_order(
                    slow_api, "GBPNZD", 2.0, "PUT", 1, "binary", "PRACTICE"
                )
            self.assertFalse(ok_to)
            self.assertIsNone(oid_to)
            self.assertEqual(len(slow_api.buy_calls), 1)
            self.assertEqual(len(slow_api.digital_calls), 0)
            self.assertIn("duplicidade", err_to)

            # 5. Exact broker outcome extraction from socket_option_closed (handles IQ Option 10^6 micro-units!)
            mock_closed_api = types.SimpleNamespace(
                api=types.SimpleNamespace(
                    socket_option_closed={
                        777: {
                            "msg": {
                                "win": "win",
                                "sum": 100.0,
                                "amount": 100000000,
                                "win_amount": 164.0,
                                "close_quote": 172.6812,
                            }
                        },
                        778: {
                            "msg": {
                                "win": "loose",
                                "sum": 200.0,
                                "amount": 200000000,
                                "win_amount": 0.0,
                                "close_quote": 206180000,
                            }
                        },
                        779: {
                            "msg": {
                                "win": "win",
                                "amount": 200000000,
                                "win_amount": 370000000,
                                "close_quote": 206.250,
                            }
                        },
                    }
                )
            )
            self.assertEqual(
                server._extract_socket_option_closed(mock_closed_api, 777, 100.0, 172.65),
                ("WIN", 64.0, 172.6812),
            )
            self.assertEqual(
                server._extract_socket_option_closed(mock_closed_api, 778, 200.0, 206.172),
                ("LOSS", -200.0, 206.18),
            )
            self.assertEqual(
                server._extract_socket_option_closed(mock_closed_api, 779, 200.0, 206.172),
                ("WIN", 170.0, 206.25),
            )

            # 6. Never crosses Non-OTC -> OTC even if only OTC is open
            class OnlyOtcOpenApi:
                def __init__(self):
                    self.tried: list[str] = []

                def check_connect(self):
                    return True

                def get_all_init_v2(self):
                    return {
                        "turbo": {
                            "actives": {
                                "1999": {
                                    "id": 1999,
                                    "name": "front.GBPNZD-OTC",
                                    "enabled": True,
                                    "is_suspended": False,
                                    "schedule": [[now_ts - 600, now_ts + 3600]],
                                }
                            }
                        },
                        "binary": {"actives": {}},
                    }

                def buy(self, amount, active, action, exp):
                    self.tried.append(active)
                    return False, "closed"

            otc_api = OnlyOtcOpenApi()
            server._refresh_open_instruments_cache(otc_api, force=True)
            ok4, _, _, _ = server.execute_iq_order(
                otc_api, "GBPNZD", 2.0, "PUT", 1, "binary", "PRACTICE"
            )
            self.assertFalse(ok4)
            self.assertFalse(any("OTC" in s.upper() for s in otc_api.tried))


if __name__ == "__main__":
    unittest.main()
