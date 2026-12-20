pragma solidity ^0.8.20;
contract Create2Probe {
  event Made(address a);
  function make(address impl, bytes32 salt) external returns (address instance) {
    bytes20 target = bytes20(impl);
    assembly {
      let ptr := mload(0x40)
      mstore(ptr, 0x3d602d80600a3d3981f3363d3d373d3d3d363d73000000000000000000000000)
      mstore(add(ptr, 0x14), shl(0x60, target))
      mstore(add(ptr, 0x28), 0x5af43d82803e903d91602b57fd5bf30000000000000000000000000000000000)
      instance := create2(0, ptr, 0x37, salt)
    }
    require(instance != address(0), "clone");
    emit Made(instance);
  }
}
