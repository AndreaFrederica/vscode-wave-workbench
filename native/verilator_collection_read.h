// SPDX-License-Identifier: MPL-2.0
#pragma once

#include <bitset>
#include <charconv>
#include <cstdint>
#include <iomanip>
#include <iostream>
#include <optional>
#include <string>
#include <string_view>
#include <type_traits>
#include <utility>

namespace wave_workbench {
struct CollectionReadValue {
  std::optional<std::string> bits;
  bool absent = false;
};

template <std::size_t Width, class Collection>
std::optional<std::string> read_unpacked_element(std::string_view path, std::string_view root,
                                                const Collection& collection) {
  if (!path.starts_with(root)) return {};
  path.remove_prefix(root.size());
  if (path.size() < 3 || path.front() != '[' || path.back() != ']') return {};
  path.remove_prefix(1);
  path.remove_suffix(1);
  int index{};
  const auto end = path.data() + path.size();
  const auto parsed = std::from_chars(path.data(), end, index);
  if (parsed.ec != std::errc{} || parsed.ptr != end || index < 0 || index >= collection.size()) return {};
  return std::bitset<Width>(collection.at(index)).to_string();
}

// Read-only request while the evaluation thread is stopped at the supplied cursor.
template <class Read>
bool read_collection_command(std::string_view command, std::uint64_t tick,
                             std::optional<std::uint64_t> ordinal, Read read) {
  constexpr std::string_view prefix = "read-collection ";
  if (!command.starts_with(prefix)) return false;
  const auto path = command.substr(prefix.size());
  const auto result = read(path);
  const auto value = [](auto sample) -> CollectionReadValue {
    if constexpr (std::is_same_v<decltype(sample), CollectionReadValue>) return sample;
    else return {std::move(sample)};
  }(result);
  std::cout << "{\"collectionRead\":{\"tick\":\"" << tick << "\",\"path\":" << std::quoted(path);
  if (ordinal) std::cout << ",\"statementOrdinal\":" << *ordinal;
  std::cout << ",\"bits\":";
  if (value.bits) std::cout << std::quoted(*value.bits);
  else std::cout << "null";
  if (value.absent) std::cout << ",\"absent\":true";
  std::cout << "}}" << std::endl;
  return true;
}
} // namespace wave_workbench
