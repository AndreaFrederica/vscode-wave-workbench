// SPDX-License-Identifier: MPL-2.0

module vcs_collection_escaped_references_tb;
  timeunit 1ns;
  timeprecision 1ns;
  class base_entry;
    int inherited = 37;
  endclass
  class entry extends base_entry;
    int value = 10;
    entry pointer;
  endclass
  entry slots[string];
  bit marker;
  initial begin
    slots["a\"b"] = new;
    #3;
    slots["a\"b"].pointer = slots["a\"b"];
    slots["a\"b"] = null;
    marker = 1;
    #2;
    slots.delete("a\"b");
    marker = 0;
    #2 $finish;
  end
endmodule
