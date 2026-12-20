// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./ERC20.sol";

contract MemeToken is ERC20 {
    address public factory;
    address public creator;
    string public description;
    string public image;
    string public telegram;
    string public twitter;
    string public website;
    bool public graduated;
    address public pair;
    uint256 public createdAt;

    address public immutable launcher;
    bool private initialized;

    constructor(address launcher_) ERC20("", "") {
        launcher = launcher_;
        initialized = true;
    }

    function initialize(
        string memory name_,
        string memory symbol_,
        string memory description_,
        string memory image_,
        string memory telegram_,
        string memory twitter_,
        string memory website_,
        address creator_
    ) external {
        require(msg.sender == launcher, "factory");
        require(!initialized, "init");
        initialized = true;
        factory = msg.sender;
        creator = creator_;
        name = name_;
        symbol = symbol_;
        description = description_;
        image = image_;
        telegram = telegram_;
        twitter = twitter_;
        website = website_;
        createdAt = block.timestamp;
    }

    modifier onlyFactory() {
        require(msg.sender == factory, "factory");
        _;
    }

    function mint(address to, uint256 amount) external onlyFactory {
        _mint(to, amount);
    }

    function burnFrom(address from, uint256 amount) external onlyFactory {
        _burn(from, amount);
    }

    function markGraduated(address pair_) external onlyFactory {
        graduated = true;
        pair = pair_;
    }
}

contract MiniPair {
    address public token;
    address public factory;
    uint256 public reserveToken;
    uint256 public reserveQuote;

    event Swapped(address indexed trader, bool isBuy, uint256 quoteAmount, uint256 tokenAmount);

    constructor(address token_, address factory_) {
        token = token_;
        factory = factory_;
    }

    function addLiquidity(uint256 tokenAmount) external payable {
        require(msg.sender == factory, "factory");
        require(reserveToken == 0 && reserveQuote == 0, "init");
        require(tokenAmount > 0 && msg.value > 0, "liquidity");
        require(ERC20(token).transferFrom(msg.sender, address(this), tokenAmount), "transfer");
        reserveToken = tokenAmount;
        reserveQuote = msg.value;
    }

    function buy() external payable returns (uint256 out) {
        require(msg.value > 0, "amount");
        uint256 inFee = msg.value * 997;
        out = (reserveToken * inFee) / (reserveQuote * 1000 + inFee);
        require(out > 0 && out < reserveToken, "out");
        reserveQuote += msg.value;
        reserveToken -= out;
        require(ERC20(token).transfer(msg.sender, out), "transfer");
        emit Swapped(msg.sender, true, msg.value, out);
    }

    function sell(uint256 amountIn) external returns (uint256 out) {
        require(amountIn > 0, "amount");
        require(ERC20(token).transferFrom(msg.sender, address(this), amountIn), "transfer");
        uint256 inFee = amountIn * 997;
        out = (reserveQuote * inFee) / (reserveToken * 1000 + inFee);
        require(out > 0 && out < reserveQuote, "out");
        reserveToken += amountIn;
        reserveQuote -= out;
        (bool ok,) = msg.sender.call{value: out}("");
        require(ok, "pay");
        emit Swapped(msg.sender, false, out, amountIn);
    }
}

contract LaunchFactory {
    uint256 public constant VIRTUAL_QUOTE = 30 ether;
    uint256 public constant VIRTUAL_TOKEN = 1_073_000_000 ether;
    uint256 public constant SALE_SUPPLY = 800_000_000 ether;
    uint256 public immutable graduateAt;
    uint256 private locked;

    struct Curve {
        address creator;
        uint256 realQuote;
        uint256 tokenSold;
        bool graduated;
        address pair;
    }

    address[] public allTokens;
    mapping(address => Curve) public curves;
    address public implementation;
    address public immutable owner;

    event Created(address indexed token, address indexed creator, string name, string symbol);
    event Traded(address indexed token, address indexed trader, bool isBuy, uint256 quoteAmount, uint256 tokenAmount);
    event Graduated(address indexed token, address pair);

    constructor(uint256 graduateAt_) {
        require(graduateAt_ > 0, "threshold");
        graduateAt = graduateAt_;
        owner = msg.sender;
    }

    function setImplementation(address implementation_) external {
        require(msg.sender == owner, "owner");
        require(implementation == address(0), "set");
        require(implementation_ != address(0), "impl");
        implementation = implementation_;
    }

    function cloneInitCodeHash() public view returns (bytes32) {
        address impl = implementation;
        bytes memory init = abi.encodePacked(
            hex"3d602d80600a3d3981f3363d3d373d3d3d363d73",
            impl,
            hex"5af43d82803e903d91602b57fd5bf3"
        );
        return keccak256(init);
    }

    function predictToken(bytes32 salt) public view returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, cloneInitCodeHash())))));
    }

    function _clone(bytes32 salt) internal returns (address instance) {
        address impl = implementation;
        require(impl != address(0), "impl");
        assembly {
            let ptr := mload(0x40)
            mstore(ptr, 0x3d602d80600a3d3981f3363d3d373d3d3d363d73000000000000000000000000)
            mstore(add(ptr, 0x14), shl(0x60, impl))
            mstore(add(ptr, 0x28), 0x5af43d82803e903d91602b57fd5bf30000000000000000000000000000000000)
            instance := create2(0, ptr, 0x37, salt)
        }
        require(instance != address(0), "clone");
    }

    modifier nonReentrant() {
        require(locked == 0, "reentrancy");
        locked = 1;
        _;
        locked = 0;
    }

    function tokenCount() external view returns (uint256) {
        return allTokens.length;
    }

    function createToken(
        string memory name_,
        string memory symbol_,
        string memory description_,
        string memory image_,
        string memory telegram_,
        string memory twitter_,
        string memory website_,
        bytes32 salt
    ) external returns (address token) {
        token = _clone(salt);
        require((uint160(token) & 0xffff) == 0x7777, "suffix");
        MemeToken(token).initialize(name_, symbol_, description_, image_, telegram_, twitter_, website_, msg.sender);
        curves[token].creator = msg.sender;
        allTokens.push(token);
        emit Created(token, msg.sender, name_, symbol_);
    }

    function buy(address token) external payable nonReentrant returns (uint256 tokensOut) {
        Curve storage c = curves[token];
        require(c.creator != address(0), "unknown");
        require(!c.graduated, "graduated");
        require(msg.value > 0, "amount");
        uint256 room = graduateAt - c.realQuote;
        require(room > 0, "full");
        uint256 quoteUsed = msg.value > room ? room : msg.value;
        (tokensOut, quoteUsed) = _quoteBuy(c, quoteUsed);
        c.realQuote += quoteUsed;
        c.tokenSold += tokensOut;
        MemeToken(token).mint(msg.sender, tokensOut);
        uint256 refund = msg.value - quoteUsed;
        if (refund > 0) {
            (bool ok,) = msg.sender.call{value: refund}("");
            require(ok, "refund");
        }
        emit Traded(token, msg.sender, true, quoteUsed, tokensOut);
        if (c.realQuote >= graduateAt) _graduate(token, c);
    }

    function sell(address token, uint256 amount) external nonReentrant returns (uint256 quoteOut) {
        Curve storage c = curves[token];
        require(c.creator != address(0) && !c.graduated, "closed");
        require(amount > 0 && amount <= c.tokenSold, "amount");
        uint256 quoteBal = VIRTUAL_QUOTE + c.realQuote;
        uint256 tokenBal = VIRTUAL_TOKEN - c.tokenSold;
        uint256 newTokenBal = tokenBal + amount;
        uint256 newQuote = (quoteBal * tokenBal) / newTokenBal;
        quoteOut = quoteBal - newQuote;
        require(quoteOut > 0 && quoteOut <= c.realQuote, "quote");
        c.tokenSold -= amount;
        c.realQuote -= quoteOut;
        MemeToken(token).burnFrom(msg.sender, amount);
        (bool ok,) = msg.sender.call{value: quoteOut}("");
        require(ok, "pay");
        emit Traded(token, msg.sender, false, quoteOut, amount);
    }

    function graduate(address token) external nonReentrant {
        Curve storage c = curves[token];
        require(c.creator != address(0) && !c.graduated, "closed");
        _graduate(token, c);
    }

    function _quoteBuy(Curve storage c, uint256 quoteUsed) internal view returns (uint256 tokensOut, uint256 used) {
        uint256 quoteBal = VIRTUAL_QUOTE + c.realQuote;
        uint256 tokenBal = VIRTUAL_TOKEN - c.tokenSold;
        uint256 newQuote = quoteBal + quoteUsed;
        tokensOut = tokenBal - (quoteBal * tokenBal) / newQuote;
        used = quoteUsed;
        uint256 left = SALE_SUPPLY - c.tokenSold;
        if (tokensOut > left) {
            tokensOut = left;
            uint256 denom = tokenBal - left;
            require(denom > 0, "empty");
            uint256 k = quoteBal * tokenBal;
            uint256 newQ = (k + denom - 1) / denom;
            require(newQ >= quoteBal, "math");
            used = newQ - quoteBal;
            require(used <= quoteUsed, "quote");
        }
        require(tokensOut > 0, "dust");
    }

    function _graduate(address token, Curve storage c) internal {
        require(c.realQuote >= graduateAt || c.tokenSold == SALE_SUPPLY, "early");
        uint256 left = SALE_SUPPLY - c.tokenSold;
        require(left > 0 && c.realQuote > 0, "liquidity");
        MiniPair pair = new MiniPair(token, address(this));
        MemeToken(token).mint(address(this), left);
        require(MemeToken(token).approve(address(pair), left), "approve");
        uint256 quote = c.realQuote;
        pair.addLiquidity{value: quote}(left);
        c.graduated = true;
        c.pair = address(pair);
        MemeToken(token).markGraduated(address(pair));
        emit Graduated(token, address(pair));
    }
}
