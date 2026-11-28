// SPDX-License-Identifier: MPL-2.0
module collection_struct_tb;
  timeunit 1ns;
  timeprecision 1ns;
  typedef struct packed { logic [7:0] code; logic valid; } packed_item_t;
  typedef struct { int count; string title; } detail_t;
  class entry;
    int count;
    string title;
    function new(int count, string title);
      this.count = count;
      this.title = title;
    endfunction
  endclass
  packed_item_t words[];
  detail_t queue[$];
  entry slots[string];
  bit marker;
  initial begin
    words = new[1];
    words[0] = '{8'h42, 1'bz};
    queue.push_back('{4, "first"});
    slots["Lane.A"] = new(17, "before");
    #3;
    words[0].code = 8'hxx;
    words[0].code = 8'h53;
    queue.push_front('{9, "second"});
    slots["Lane.A"].count = 18;
    slots.delete("Lane.A");
    marker = 1;
    #2;
    slots["Lane.A"] = new(40, "again");
    marker = 0;
    #2 $finish;
  end
endmodule
