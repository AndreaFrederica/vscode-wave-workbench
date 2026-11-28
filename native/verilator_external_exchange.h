// SPDX-License-Identifier: MPL-2.0
#pragma once

#include "verilator_checkpoint.h"
#include <iostream>
#include <string>
#include <vector>

namespace wave_workbench {
class ExternalExchange {
 public:
  std::string request(std::uint64_t tick, std::string_view bytes) {
    return exchange(tick, bytes, false);
  }

  std::vector<std::string> collect(std::uint64_t tick) {
    const auto bytes = exchange(tick, {}, true);
    std::vector<std::string> messages;
    for (std::size_t offset = 0; offset < bytes.size();) {
      if (bytes.size() - offset < 4) throw std::runtime_error("Incomplete external input length.");
      std::uint32_t length = 0;
      for (int byte = 0; byte < 4; ++byte)
        length = (length << 8) | static_cast<unsigned char>(bytes[offset++]);
      if (length > bytes.size() - offset) throw std::runtime_error("Incomplete external input message.");
      messages.emplace_back(bytes, offset, length);
      offset += length;
    }
    return messages;
  }

  std::uint64_t position() const { return ordinal_; }

  friend VerilatedSerialize& operator<<(VerilatedSerialize& save, const ExternalExchange& channel) {
    return save << channel.ordinal_;
  }

  friend VerilatedDeserialize& operator>>(VerilatedDeserialize& restore, ExternalExchange& channel) {
    return restore >> channel.ordinal_;
  }

 private:
  std::string exchange(std::uint64_t tick, std::string_view bytes, bool collect) {
    constexpr std::size_t maximumBytes = 65536;
    if (bytes.size() > maximumBytes)
      throw std::runtime_error("External exchange request is too large.");
    constexpr char hex[] = "0123456789abcdef";
    std::string encoded;
    encoded.reserve(2 * bytes.size());
    for (unsigned char byte : bytes) {
      encoded += hex[byte >> 4];
      encoded += hex[byte & 15];
    }
    std::cout << "{\"externalExchange\":{\"ordinal\":" << ordinal_
              << ",\"tick\":\"" << tick << "\",\"request\":\"" << encoded << "\""
              << (collect ? ",\"collect\":true" : "") << "}}" << std::endl;
    std::string reply;
    const auto prefix = "exchange-reply " + std::to_string(ordinal_) + " ";
    if (!std::getline(std::cin, reply) || !reply.starts_with(prefix))
      throw std::runtime_error("External exchange response does not match the request.");
    const auto body = std::string_view{reply}.substr(prefix.size());
    if (body.size() > 2 * maximumBytes || body.size() % 2)
      throw std::runtime_error("Invalid external exchange response size.");
    std::string result;
    result.reserve(body.size() / 2);
    for (std::size_t index = 0; index < body.size(); index += 2)
      result += static_cast<char>(16 * hexDigit(body[index]) + hexDigit(body[index + 1]));
    ++ordinal_;
    return result;
  }

  static unsigned hexDigit(char value) {
    if ('0' <= value && value <= '9') return value - '0';
    if ('a' <= value && value <= 'f') return 10 + value - 'a';
    throw std::runtime_error("Invalid external exchange response byte.");
  }

  std::uint64_t ordinal_ = 0;
};
} // namespace wave_workbench
