import assert from "node:assert/strict";
import test from "node:test";
import { neighboringAsset } from "../lib/asset-navigation.ts";

const ASSETS = ["BTC", "ETH", "SOL", "ADA"];

test("asset-navigation: meio da lista anda ±1", () => {
  assert.equal(neighboringAsset(ASSETS, "ETH", 1), "SOL");
  assert.equal(neighboringAsset(ASSETS, "ETH", -1), "BTC");
  assert.equal(neighboringAsset(ASSETS, "SOL", 1), "ADA");
  assert.equal(neighboringAsset(ASSETS, "SOL", -1), "ETH");
});

test("asset-navigation: wrap-around no início e no fim", () => {
  assert.equal(neighboringAsset(ASSETS, "BTC", -1), "ADA");
  assert.equal(neighboringAsset(ASSETS, "ADA", 1), "BTC");
});

test("asset-navigation: ativo fora da lista vai para as pontas", () => {
  assert.equal(neighboringAsset(ASSETS, "XRP", 1), "BTC");
  assert.equal(neighboringAsset(ASSETS, "XRP", -1), "ADA");
});

test("asset-navigation: lista vazia retorna null e unitária retorna o próprio ativo", () => {
  assert.equal(neighboringAsset([], "BTC", 1), null);
  assert.equal(neighboringAsset([], "BTC", -1), null);
  assert.equal(neighboringAsset(["BTC"], "BTC", 1), "BTC");
  assert.equal(neighboringAsset(["BTC"], "BTC", -1), "BTC");
});
