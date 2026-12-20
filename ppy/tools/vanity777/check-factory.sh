#!/bin/bash
F=0xc5c9fD43fAb50d17bb68f73b7F8D18917FcB7Ea0
OLD=0xB60Fc42fC0BC9f52F2709029A57fdB8FecD87b65
D=0x56aB9AfFc40180d2C6A5750E876741B2Ff57CA31
rpc() { curl -s http://127.0.0.1:8545 -H 'content-type: application/json' -d "$1"; }
echo CODE_F=$(rpc '{"jsonrpc":"2.0","id":1,"method":"eth_getCode","params":["'"$F"'","latest"]}' | python3 -c 'import sys,json; r=json.load(sys.stdin).get("result") or ""; print(len(r))')
echo CODE_OLD=$(rpc '{"jsonrpc":"2.0","id":1,"method":"eth_getCode","params":["'"$OLD"'","latest"]}' | python3 -c 'import sys,json; r=json.load(sys.stdin).get("result") or ""; print(len(r))')
echo IMPL=$(rpc '{"jsonrpc":"2.0","id":1,"method":"eth_call","params":[{"to":"'"$F"'","data":"0x5c60da1b"},"latest"]}')
echo OWNER=$(rpc '{"jsonrpc":"2.0","id":1,"method":"eth_call","params":[{"to":"'"$F"'","data":"0x8da5cb5b"},"latest"]}')
echo NONCE=$(rpc '{"jsonrpc":"2.0","id":1,"method":"eth_getTransactionCount","params":["'"$D"'","latest"]}')
echo BAL=$(rpc '{"jsonrpc":"2.0","id":1,"method":"eth_getBalance","params":["'"$D"'","latest"]}')
echo ACCOUNTS=$(rpc '{"jsonrpc":"2.0","id":1,"method":"eth_accounts","params":[]}')
echo TX=$(rpc '{"jsonrpc":"2.0","id":1,"method":"eth_getTransactionReceipt","params":["0x2a017f8188020b70912d82aabc7b78122fdae65d8261407b580aff3535d5727d"]}')
