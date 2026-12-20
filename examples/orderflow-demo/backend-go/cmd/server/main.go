package main

import (
	"fmt"
	"log"
	"net/http"
	"os"

	"orderflow/httpapi"
)

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8085"
	}
	addr := fmt.Sprintf("127.0.0.1:%s", port)
	log.Printf("OrderFlow Go API listening on http://%s", addr)
	if err := http.ListenAndServe(addr, httpapi.NewServer()); err != nil {
		log.Fatal(err)
	}
}
